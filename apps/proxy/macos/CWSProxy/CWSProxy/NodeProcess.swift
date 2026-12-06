import Darwin
import Foundation

final class NodeProcess {
  private var process: Process?
  private(set) var lastOutput = ""

  var isRunning: Bool {
    process?.isRunning == true
  }

  func start(
    hidSocket: String,
    bleSocket: String,
    ipcToken: String,
    preferredPort: Int = 8788
  ) throws -> Int {
    stop()
    cleanupStaleProxyListeners(port: preferredPort)
    let chosenPort = selectBindPort(preferred: preferredPort)

    guard let resources = Bundle.main.resourceURL else {
      throw HidError.listenFailed("missing Resources")
    }
    let main = resources.appendingPathComponent("proxy/main.cjs")
    let nodePath = resources.appendingPathComponent("proxy/node_modules").path
    let ui = resources.appendingPathComponent("ui").path
    guard FileManager.default.fileExists(atPath: main.path) else {
      throw HidError.listenFailed("bundled proxy missing at \(main.path)")
    }
    guard let node = resolveNode(in: resources) else {
      throw HidError.listenFailed("node binary not found (bundled or /opt/homebrew/bin/node)")
    }

    let child = Process()
    child.executableURL = node
    child.arguments = [main.path, "--ui-port", "\(chosenPort)"]
    var env = ProcessInfo.processInfo.environment
    env["HOME"] = FileManager.default.homeDirectoryForCurrentUser.path
    env["TMPDIR"] = FileManager.default.temporaryDirectory.path
    env["CWS_HID_SOCKET"] = hidSocket
    env["CWS_BLE_SOCKET"] = bleSocket
    env["CWS_IPC_TOKEN"] = ipcToken
    env["CWS_NO_OPEN"] = "1"
    env["CWS_UI_DIR"] = ui
    env["NODE_PATH"] = nodePath
    child.environment = env
    child.currentDirectoryURL = resources

    let pipe = Pipe()
    child.standardOutput = pipe
    child.standardError = pipe
    pipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
      let data = handle.availableData
      if data.isEmpty {
        return
      }
      if let text = String(data: data, encoding: .utf8), !text.isEmpty {
        fputs(text, stderr)
        DispatchQueue.main.async {
          self?.lastOutput += text
          if self?.lastOutput.count ?? 0 > 8_000 {
            self?.lastOutput = String(self!.lastOutput.suffix(4_000))
          }
        }
      }
    }
    child.terminationHandler = { _ in
      pipe.fileHandleForReading.readabilityHandler = nil
    }
    try child.run()
    process = child
    return chosenPort
  }

  func stop() {
    guard let child = process else {
      return
    }
    process = nil
    if child.isRunning {
      child.terminate()
      let deadline = Date().addingTimeInterval(1.2)
      while child.isRunning, Date() < deadline {
        Thread.sleep(forTimeInterval: 0.04)
      }
      if child.isRunning {
        kill(child.processIdentifier, SIGKILL)
      }
    }
  }

  deinit {
    stop()
  }

  private func isStaleCwsProxyProcess(_ pid: Int32) -> Bool {
    guard kill(pid, 0) == 0 else {
      return false
    }
    let ps = Process()
    ps.executableURL = URL(fileURLWithPath: "/bin/ps")
    ps.arguments = ["-p", "\(pid)", "-o", "args="]
    let out = Pipe()
    ps.standardOutput = out
    ps.standardError = Pipe()
    do {
      try ps.run()
      ps.waitUntilExit()
    } catch {
      return false
    }
    let args = (String(data: out.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? "")
      .lowercased()
    return args.contains("proxy/main.cjs")
      || args.contains("cws-proxy")
      || args.contains("cwsnode")
  }

  private func cleanupStaleProxyListeners(port: Int) {
    let task = Process()
    task.executableURL = URL(fileURLWithPath: "/usr/sbin/lsof")
    task.arguments = ["-t", "-nP", "-iTCP:\(port)", "-sTCP:LISTEN"]
    let pipe = Pipe()
    task.standardOutput = pipe
    task.standardError = Pipe()
    do {
      try task.run()
      task.waitUntilExit()
    } catch {
      return
    }
    let text = String(data: pipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
    let selfPid = ProcessInfo.processInfo.processIdentifier
    var stalePids: [Int32] = []
    for line in text.split(whereSeparator: \.isNewline) {
      guard let pid = Int32(line.trimmingCharacters(in: .whitespacesAndNewlines)),
            pid > 0,
            pid != selfPid,
            isStaleCwsProxyProcess(pid)
      else {
        continue
      }
      stalePids.append(pid)
      kill(pid, SIGTERM)
    }
    guard !stalePids.isEmpty else {
      return
    }
    let deadline = Date().addingTimeInterval(0.6)
    while Date() < deadline {
      if stalePids.allSatisfy({ kill($0, 0) != 0 }) {
        return
      }
      Thread.sleep(forTimeInterval: 0.04)
    }
    for pid in stalePids where kill(pid, 0) == 0 {
      kill(pid, SIGKILL)
    }
  }

  private func canBindLoopback(port: UInt16) -> Int? {
    let fd = Darwin.socket(AF_INET, SOCK_STREAM, 0)
    if fd < 0 {
      return nil
    }
    defer { Darwin.close(fd) }
    var yes: Int32 = 1
    _ = setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &yes, socklen_t(MemoryLayout<Int32>.size))
    var addr = sockaddr_in()
    addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
    addr.sin_family = sa_family_t(AF_INET)
    addr.sin_port = port.bigEndian
    addr.sin_addr = in_addr(s_addr: inet_addr("127.0.0.1"))
    let bound = withUnsafePointer(to: &addr) { ptr in
      ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sa in
        Darwin.bind(fd, sa, socklen_t(MemoryLayout<sockaddr_in>.size))
      }
    }
    guard bound == 0 else {
      return nil
    }
    var assigned = sockaddr_in()
    var len = socklen_t(MemoryLayout<sockaddr_in>.size)
    let ok = withUnsafeMutablePointer(to: &assigned) { ptr in
      ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sa in
        Darwin.getsockname(fd, sa, &len)
      }
    }
    guard ok == 0 else {
      return Int(port)
    }
    return Int(UInt16(bigEndian: assigned.sin_port))
  }

  private func selectBindPort(preferred: Int) -> Int {
    for candidate in preferred..<(preferred + 12) {
      if let okPort = canBindLoopback(port: UInt16(candidate)) {
        return okPort
      }
    }
    return canBindLoopback(port: 0) ?? preferred
  }

  private func resolveNode(in resources: URL) -> URL? {
    let bundled = resources.appendingPathComponent("node")
    let candidates = [
      bundled,
      URL(fileURLWithPath: "/opt/homebrew/bin/node"),
      URL(fileURLWithPath: "/usr/local/bin/node"),
    ]
    return candidates.first { FileManager.default.isExecutableFile(atPath: $0.path) }
  }
}
