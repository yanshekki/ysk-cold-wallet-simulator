import AppKit
import Combine
import Darwin
import Foundation

@MainActor
final class ProxySession: ObservableObject {
  nonisolated(unsafe) static var keepInMenuBarEnabled = true

  @Published var uiURL: URL?
  @Published var errorMessage: String?
  @Published var ready = false
  @Published var running = false
  @Published var radioMode = "IDLE"
  @Published var connectedLabel = ""

  private(set) var uiPort = 8788
  private let preferredPort = 8788
  private let ipcToken = UUID().uuidString
  private var started = false
  private var hid: HidServer?
  private var ble: BleServer?
  private let node = NodeProcess()
  private var statusTimer: Timer?
  private var settingsPollTick = 0

  /// App Sandbox rejects Unix-domain bind under `/tmp` (`EPERM`). Keep the
  /// per-PID `0600` sockets from IPC hardening, but place them in the
  /// container temporary directory that Node also receives as `TMPDIR`.
  let socketPath = ProxySession.ipcSocketPath(kind: "hid")
  let bleSocketPath = ProxySession.ipcSocketPath(kind: "ble")

  private nonisolated static func ipcSocketPath(kind: String) -> String {
    let tmp = FileManager.default.temporaryDirectory
    try? FileManager.default.createDirectory(at: tmp, withIntermediateDirectories: true)
    let uid = Darwin.getuid()
    let pid = ProcessInfo.processInfo.processIdentifier
    return tmp.appendingPathComponent("cws-\(uid)-\(pid)-\(kind).sock").path
  }

  func start() {
    if started {
      return
    }
    started = true
    errorMessage = nil
    NotificationCenter.default.addObserver(
      forName: NSApplication.willTerminateNotification,
      object: nil,
      queue: .main
    ) { [weak self] _ in
      Task { @MainActor in
        self?.stop()
      }
    }
    do {
      let hid = HidServer(socketPath: socketPath, expectedToken: ipcToken)
      let ble = BleServer(socketPath: bleSocketPath, expectedToken: ipcToken)
      try hid.start()
      try ble.start()
      self.hid = hid
      self.ble = ble
    } catch {
      started = false
      errorMessage = error.localizedDescription
      return
    }

    let hidSock = socketPath
    let bleSock = bleSocketPath
    let token = ipcToken
    let prefPort = preferredPort
    let nodeRef = node
    Task.detached(priority: .userInitiated) { [weak self] in
      do {
        let port = try nodeRef.start(
          hidSocket: hidSock,
          bleSocket: bleSock,
          ipcToken: token,
          preferredPort: prefPort
        )
        let url = URL(string: "http://127.0.0.1:\(port)/")!
        await MainActor.run {
          self?.uiPort = port
        }
        await self?.waitForUi(url)
      } catch {
        await MainActor.run {
          self?.started = false
          self?.errorMessage = error.localizedDescription
        }
      }
    }
  }

  func restart() {
    stop()
    start()
  }

  func stop() {
    statusTimer?.invalidate()
    statusTimer = nil
    let nodeRef = node
    Task.detached(priority: .utility) {
      nodeRef.stop()
    }
    hid?.stop()
    ble?.stop()
    hid = nil
    ble = nil
    started = false
    ready = false
    running = false
    radioMode = "IDLE"
    connectedLabel = ""
  }

  func requestToggle() {
    if running {
      requestStop()
    } else {
      requestStart()
    }
  }

  func requestStart() {
    post("start")
  }

  func requestStop() {
    ble?.dropLink()
    post("stop") { [weak self] ok in
      if !ok {
        self?.recoverNode()
      }
    }
  }

  private func startStatusPoll() {
    statusTimer?.invalidate()
    statusTimer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in
      Task { @MainActor in
        await self?.refreshRunning()
      }
    }
  }

  private func refreshRunning() async {
    guard let url = URL(string: "http://127.0.0.1:\(uiPort)/status") else {
      return
    }
    if let (data, response) = try? await URLSession.shared.data(from: url),
       (response as? HTTPURLResponse)?.statusCode == 200,
       let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
      running = obj["running"] as? Bool ?? false
      radioMode = obj["radio"] as? String ?? (running ? "SCAN" : "IDLE")
      let model = (obj["modelName"] as? String) ?? ""
      let phone = (obj["phoneName"] as? String) ?? ""
      if !model.isEmpty && !phone.isEmpty {
        connectedLabel = "\(model) · \(phone)"
      } else {
        connectedLabel = phone
      }
    }

    settingsPollTick += 1
    if settingsPollTick % 6 == 1,
       let settingsUrl = URL(string: "http://127.0.0.1:\(uiPort)/settings"),
       let (sData, sRes) = try? await URLSession.shared.data(from: settingsUrl),
       (sRes as? HTTPURLResponse)?.statusCode == 200,
       let sObj = try? JSONSerialization.jsonObject(with: sData) as? [String: Any],
       let keep = sObj["keepInMenuBar"] as? Bool {
      Self.keepInMenuBarEnabled = keep
    }
  }

  private func recoverNode() {
    let hidSock = socketPath
    let bleSock = bleSocketPath
    let token = ipcToken
    let prefPort = uiPort
    let nodeRef = node
    Task.detached(priority: .userInitiated) { [weak self] in
      nodeRef.stop()
      do {
        let port = try nodeRef.start(
          hidSocket: hidSock,
          bleSocket: bleSock,
          ipcToken: token,
          preferredPort: prefPort
        )
        let url = URL(string: "http://127.0.0.1:\(port)/")!
        await MainActor.run {
          self?.uiPort = port
        }
        await self?.waitForUi(url)
      } catch {
        await MainActor.run {
          self?.errorMessage = error.localizedDescription
        }
      }
    }
  }

  private func post(_ path: String, done: ((Bool) -> Void)? = nil) {
    guard let url = URL(string: "http://127.0.0.1:\(uiPort)/\(path)") else {
      done?(false)
      return
    }
    var request = URLRequest(url: url)
    request.httpMethod = "POST"
    request.setValue("1", forHTTPHeaderField: "X-CWS-Proxy")
    request.timeoutInterval = 1.5
    URLSession.shared.dataTask(with: request) { _, response, _ in
      let ok = (response as? HTTPURLResponse)?.statusCode == 200
      DispatchQueue.main.async {
        done?(ok)
      }
    }.resume()
  }

  private func waitForUi(_ url: URL) async {
    for _ in 0..<50 {
      if Task.isCancelled {
        return
      }
      if let (_, response) = try? await URLSession.shared.data(from: url),
         (response as? HTTPURLResponse)?.statusCode == 200 {
        uiURL = url
        ready = true
        errorMessage = nil
        startStatusPoll()
        return
      }
      try? await Task.sleep(nanoseconds: 200_000_000)
    }
    let extra = node.lastOutput.trimmingCharacters(in: .whitespacesAndNewlines)
    errorMessage = extra.isEmpty
      ? "proxy UI did not start on \(url.absoluteString)"
      : extra
  }
}
