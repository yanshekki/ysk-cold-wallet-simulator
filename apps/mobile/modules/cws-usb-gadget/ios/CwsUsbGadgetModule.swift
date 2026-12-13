import Darwin
import ExpoModulesCore
import Foundation

public final class CwsUsbGadgetModule: Module {
  private let ioQueue = DispatchQueue(label: "hk.ysk.cws.usb.tunnel", qos: .userInitiated)
  private let lock = NSLock()
  private var serverFd: Int32 = -1
  private var clientFd: Int32 = -1
  private var running = false
  private var boundPort: Int = 0

  public func definition() -> ModuleDefinition {
    Name("CwsUsbGadget")

    Events("onClientStateChanged", "onTunnelData")

    OnDestroy {
      self.stopInternal()
    }

    AsyncFunction("probeCapabilities") { () -> [String: Any] in
      return [
        "platform": "ios",
        "tunnelSupported": true,
        "transportHint": "usbmuxd",
        "developerOptionsEnabled": true,
        "usbDebuggingEnabled": true
      ]
    }

    AsyncFunction("checkPrerequisites") { () -> [String: Any] in
      return [
        "platform": "ios",
        "developerOptionsEnabled": true,
        "usbDebuggingEnabled": true
      ]
    }

    AsyncFunction("openDeveloperSettings") { () -> Bool in
      return false
    }

    AsyncFunction("startTunnelServer") { (port: Int) -> [String: Any] in
      return try self.startServerInternal(port: port)
    }

    AsyncFunction("sendTunnelData") { (base64: String) -> Bool in
      guard let data = Data(base64Encoded: base64), !data.isEmpty else {
        return false
      }
      return self.writeClientBytes(data)
    }

    AsyncFunction("stopTunnelServer") {
      self.stopInternal()
    }
  }

  private func startServerInternal(port: Int) throws -> [String: Any] {
    stopInternal()

    let fd = Darwin.socket(AF_INET, SOCK_STREAM, IPPROTO_TCP)
    guard fd >= 0 else {
      throw NSError(
        domain: "CwsUsbGadget",
        code: Int(errno),
        userInfo: [NSLocalizedDescriptionKey: "Failed to create loopback TCP socket (errno \(errno))"]
      )
    }

    var yes: Int32 = 1
    _ = setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &yes, socklen_t(MemoryLayout<Int32>.size))
    _ = setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &yes, socklen_t(MemoryLayout<Int32>.size))

    var addr = sockaddr_in()
    addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
    addr.sin_family = sa_family_t(AF_INET)
    addr.sin_port = UInt16(clamping: port).bigEndian
    addr.sin_addr = in_addr(s_addr: UInt32(INADDR_LOOPBACK).bigEndian)

    let bindRc = withUnsafePointer(to: &addr) { ptr in
      ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sa in
        Darwin.bind(fd, sa, socklen_t(MemoryLayout<sockaddr_in>.size))
      }
    }
    guard bindRc == 0 else {
      let err = errno
      Darwin.close(fd)
      throw NSError(
        domain: "CwsUsbGadget",
        code: Int(err),
        userInfo: [NSLocalizedDescriptionKey: "Failed to bind 127.0.0.1:\(port) (errno \(err))"]
      )
    }

    guard Darwin.listen(fd, 4) == 0 else {
      let err = errno
      Darwin.close(fd)
      throw NSError(
        domain: "CwsUsbGadget",
        code: Int(err),
        userInfo: [NSLocalizedDescriptionKey: "Failed to listen on 127.0.0.1:\(port) (errno \(err))"]
      )
    }

    var actualAddr = sockaddr_in()
    var actualLen = socklen_t(MemoryLayout<sockaddr_in>.size)
    _ = withUnsafeMutablePointer(to: &actualAddr) { ptr in
      ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sa in
        getsockname(fd, sa, &actualLen)
      }
    }
    let resolvedPort = Int(UInt16(bigEndian: actualAddr.sin_port))

    lock.lock()
    serverFd = fd
    boundPort = resolvedPort
    running = true
    lock.unlock()

    ioQueue.async { [weak self] in
      self?.acceptLoop(listenFd: fd)
    }

    return [
      "port": resolvedPort,
      "host": "127.0.0.1",
      "transport": "usbmuxd"
    ]
  }

  private func acceptLoop(listenFd: Int32) {
    while true {
      lock.lock()
      let stillRunning = running && serverFd == listenFd
      lock.unlock()
      if !stillRunning {
        break
      }

      var peer = sockaddr_in()
      var peerLen = socklen_t(MemoryLayout<sockaddr_in>.size)
      let accepted = withUnsafeMutablePointer(to: &peer) { ptr in
        ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sa in
          Darwin.accept(listenFd, sa, &peerLen)
        }
      }
      if accepted < 0 {
        if errno == EINTR {
          continue
        }
        break
      }

      let peerAddr = UInt32(bigEndian: peer.sin_addr.s_addr)
      if peerAddr != UInt32(INADDR_LOOPBACK).bigEndian {
        Darwin.close(accepted)
        continue
      }

      var one: Int32 = 1
      _ = setsockopt(accepted, IPPROTO_TCP, TCP_NODELAY, &one, socklen_t(MemoryLayout<Int32>.size))
      _ = setsockopt(accepted, SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout<Int32>.size))

      lock.lock()
      if clientFd >= 0 {
        lock.unlock()
        Darwin.close(accepted)
        continue
      }
      clientFd = accepted
      lock.unlock()

      sendEvent("onClientStateChanged", [
        "connected": true,
        "transport": "usbmuxd",
        "remote": "127.0.0.1"
      ])

      DispatchQueue.global(qos: .userInitiated).async { [weak self] in
        self?.readClientLoop(fd: accepted)
      }
    }
  }

  private func readClientLoop(fd: Int32) {
    var buffer = [UInt8](repeating: 0, count: 4096)
    while true {
      let count = Darwin.read(fd, &buffer, buffer.count)
      if count > 0 {
        let data = Data(bytes: buffer, count: count)
        sendEvent("onTunnelData", ["base64": data.base64EncodedString()])
        continue
      }
      if count < 0 && errno == EINTR {
        continue
      }
      break
    }

    var shouldNotifyDisconnect = false
    lock.lock()
    if clientFd == fd {
      clientFd = -1
      shouldNotifyDisconnect = true
    }
    lock.unlock()
    Darwin.close(fd)

    if shouldNotifyDisconnect {
      sendEvent("onClientStateChanged", [
        "connected": false,
        "transport": "usbmuxd"
      ])
    }
  }

  private func writeClientBytes(_ data: Data) -> Bool {
    lock.lock()
    let fd = clientFd
    lock.unlock()
    guard fd >= 0 else {
      return false
    }

    return data.withUnsafeBytes { rawBuffer -> Bool in
      guard let base = rawBuffer.bindMemory(to: UInt8.self).baseAddress else {
        return false
      }
      var written = 0
      while written < data.count {
        let rc = Darwin.write(fd, base.advanced(by: written), data.count - written)
        if rc > 0 {
          written += rc
          continue
        }
        if rc < 0 && errno == EINTR {
          continue
        }
        return false
      }
      return true
    }
  }

  private func stopInternal() {
    lock.lock()
    running = false
    let sfd = serverFd
    let cfd = clientFd
    serverFd = -1
    clientFd = -1
    boundPort = 0
    lock.unlock()

    if cfd >= 0 {
      Darwin.shutdown(cfd, SHUT_RDWR)
      Darwin.close(cfd)
    }
    if sfd >= 0 {
      Darwin.shutdown(sfd, SHUT_RDWR)
      Darwin.close(sfd)
    }
  }
}
