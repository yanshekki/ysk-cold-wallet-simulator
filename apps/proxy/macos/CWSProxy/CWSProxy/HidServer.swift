import Darwin
import Foundation

final class HidServer {
  let socketPath: String
  let expectedToken: String
  private let lock = NSLock()
  private let sendLock = NSLock()
  private var listenFd: Int32 = -1
  private var clientFd: Int32 = -1
  private var running = false
  private var hid: HidDevice?
  private var hidVid = -1
  private var hidPid = -1

  init(socketPath: String, expectedToken: String) {
    self.socketPath = socketPath
    self.expectedToken = expectedToken
  }

  func start() throws {
    unlink(socketPath)
    let fd = Darwin.socket(AF_UNIX, SOCK_STREAM, 0)
    if fd < 0 {
      throw HidError.listenFailed("socket: \(String(cString: strerror(errno)))")
    }
    var addr = sockaddr_un()
    addr.sun_family = sa_family_t(AF_UNIX)
    let pathLimit = MemoryLayout.size(ofValue: addr.sun_path)
    let copied: Bool = socketPath.withCString { src in
      withUnsafeMutablePointer(to: &addr.sun_path) { dest in
        dest.withMemoryRebound(to: CChar.self, capacity: pathLimit) { cDest in
          if strnlen(src, pathLimit) >= pathLimit {
            return false
          }
          strncpy(cDest, src, pathLimit - 1)
          return true
        }
      }
    }
    if !copied {
      Darwin.close(fd)
      throw HidError.listenFailed("socket path too long")
    }
    let bindSize = socklen_t(MemoryLayout<sockaddr_un>.size)
    let bound = withUnsafePointer(to: &addr) { pointer in
      pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockaddrPtr in
        Darwin.bind(fd, sockaddrPtr, bindSize)
      }
    }
    if bound != 0 {
      Darwin.close(fd)
      throw HidError.listenFailed("bind: \(String(cString: strerror(errno)))")
    }
    _ = Darwin.chmod(socketPath, mode_t(S_IRUSR | S_IWUSR))
    if Darwin.listen(fd, 8) != 0 {
      Darwin.close(fd)
      unlink(socketPath)
      throw HidError.listenFailed("listen: \(String(cString: strerror(errno)))")
    }
    lock.lock()
    listenFd = fd
    running = true
    lock.unlock()
    Thread.detachNewThread { [weak self] in
      self?.acceptLoop()
    }
  }

  func stop() {
    lock.lock()
    running = false
    let listen = listenFd
    listenFd = -1
    let client = clientFd
    clientFd = -1
    let device = hid
    hid = nil
    hidVid = -1
    hidPid = -1
    lock.unlock()
    if listen >= 0 {
      Darwin.shutdown(listen, SHUT_RDWR)
      Darwin.close(listen)
    }
    if client >= 0 {
      Darwin.shutdown(client, SHUT_RDWR)
      Darwin.close(client)
    }
    device?.close()
    unlink(socketPath)
  }

  private func acceptLoop() {
    while true {
      lock.lock()
      let listen = listenFd
      let alive = running
      lock.unlock()
      if !alive || listen < 0 {
        break
      }
      let fd = Darwin.accept(listen, nil, nil)
      if fd < 0 {
        continue
      }
      lock.lock()
      if !running {
        lock.unlock()
        Darwin.close(fd)
        continue
      }
      lock.unlock()
      Thread.detachNewThread { [weak self] in
        self?.readLoop(fd)
      }
    }
  }

  private func authorizeAndPromote(_ fd: Int32, token: String?) -> Bool {
    guard !expectedToken.isEmpty, HidCodec.tokensEqual(token, expectedToken) else {
      return false
    }
    lock.lock()
    if !running {
      lock.unlock()
      return false
    }
    let previous = clientFd
    clientFd = fd
    lock.unlock()
    if previous >= 0 && previous != fd {
      Darwin.shutdown(previous, SHUT_RDWR)
      Darwin.close(previous)
    }
    return true
  }

  private func readLoop(_ fd: Int32) {
    var localIncoming = Data()
    var authenticated = false
    while true {
      lock.lock()
      let alive = running && (!authenticated || clientFd == fd)
      lock.unlock()
      if !alive {
        Darwin.close(fd)
        return
      }
      var chunk = [UInt8](repeating: 0, count: 4096)
      let n = Darwin.recv(fd, &chunk, chunk.count, 0)
      if n <= 0 {
        if authenticated {
          dropClient(fd)
        } else {
          Darwin.close(fd)
        }
        return
      }
      localIncoming.append(contentsOf: chunk.prefix(n))
      do {
        let frames = try HidCodec.take(
          from: &localIncoming,
          maxFrame: authenticated ? HidCodec.maxFrame : HidCodec.maxUnauthFrame
        )
        for frame in frames {
          if !authenticated {
            guard authorizeAndPromote(fd, token: frame.token) else {
              Darwin.shutdown(fd, SHUT_RDWR)
              Darwin.close(fd)
              return
            }
            authenticated = true
          } else if !HidCodec.tokensEqual(frame.token, expectedToken) {
            dropClient(fd)
            return
          }
          handle(frame)
        }
      } catch {
        if authenticated {
          send(.init(op: .error, message: error.localizedDescription))
          dropClient(fd)
        } else {
          Darwin.close(fd)
        }
        return
      }
    }
  }

  private func bindHost(_ device: HidDevice) {
    device.onHostReport = { [weak self] report in
      DispatchQueue.global(qos: .userInitiated).async {
        self?.send(.init(op: .input, report: report.base64EncodedString()))
      }
    }
  }

  private func handle(_ frame: HidFrame) {
    switch frame.op {
    case .open:
      let vid = frame.vid ?? 0
      let pid = frame.pid ?? 0
      lock.lock()
      let existing = hid
      let reuse = existing != nil && hidVid == vid && hidPid == pid
      lock.unlock()
      if reuse, let existing {
        bindHost(existing)
        send(.init(op: .ok))
        return
      }
      dropHid()
      Thread.sleep(forTimeInterval: 0.15)
      guard let raw = frame.descriptor, let descriptor = Data(base64Encoded: raw) else {
        send(.init(op: .error, message: HidError.missingDescriptor.localizedDescription))
        return
      }
      do {
        let device = try HidDevice(
          vid: vid,
          pid: pid,
          name: frame.name ?? "CWS",
          descriptor: descriptor
        )
        bindHost(device)
        lock.lock()
        hid = device
        hidVid = vid
        hidPid = pid
        lock.unlock()
        send(.init(op: .ok))
      } catch {
        send(.init(op: .error, message: error.localizedDescription))
      }
    case .write:
      guard let raw = frame.report, let report = Data(base64Encoded: raw) else {
        return
      }
      lock.lock()
      let device = hid
      lock.unlock()
      do {
        try device?.writeToHost(report)
      } catch {
        send(.init(op: .error, message: error.localizedDescription))
      }
    case .close:
      dropHid()
    default:
      break
    }
  }

  private func send(_ frame: HidFrame) {
    guard let data = try? HidCodec.encode(frame) else {
      return
    }
    lock.lock()
    let fd = clientFd
    lock.unlock()
    guard fd >= 0 else {
      return
    }
    sendLock.lock()
    defer { sendLock.unlock() }
    data.withUnsafeBytes { raw in
      guard let base = raw.bindMemory(to: UInt8.self).baseAddress else {
        return
      }
      var sent = 0
      while sent < data.count {
        let n = Darwin.send(fd, base + sent, data.count - sent, 0)
        if n <= 0 {
          return
        }
        sent += n
      }
    }
  }

  private func dropClient(_ expected: Int32) {
    lock.lock()
    guard clientFd == expected else {
      lock.unlock()
      return
    }
    clientFd = -1
    hid?.onHostReport = nil
    lock.unlock()
    if expected >= 0 {
      Darwin.close(expected)
    }
  }

  func dropDevice() {
    dropHid()
  }

  private func dropHid() {
    lock.lock()
    let device = hid
    hid = nil
    hidVid = -1
    hidPid = -1
    lock.unlock()
    device?.close()
  }
}
