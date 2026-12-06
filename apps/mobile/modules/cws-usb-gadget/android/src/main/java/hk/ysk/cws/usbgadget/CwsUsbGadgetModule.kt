package hk.ysk.cws.usbgadget

import android.util.Base64
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket

class CwsUsbGadgetModule : Module() {
  private val lock = Any()
  private var serverSocket: ServerSocket? = null
  private var clientSocket: Socket? = null
  private var tunnelRunning = false

  override fun definition() = ModuleDefinition {
    Name("CwsUsbGadget")

    Events("onClientStateChanged", "onTunnelData")

    OnDestroy {
      stopTunnelInternal()
    }

    AsyncFunction("probeCapabilities") {
      mapOf(
        "platform" to "android",
        "tunnelSupported" to true,
        "transportHint" to "adb"
      )
    }

    AsyncFunction("startTunnelServer") { port: Int ->
      startTunnelInternal(port)
    }

    AsyncFunction("sendTunnelData") { base64: String ->
      val bytes = Base64.decode(base64, Base64.DEFAULT)
      writeTunnelBytes(bytes)
    }

    AsyncFunction("stopTunnelServer") {
      stopTunnelInternal()
    }
  }

  private fun startTunnelInternal(port: Int): Map<String, Any> {
    stopTunnelInternal()

    val server = ServerSocket()
    server.reuseAddress = true
    server.bind(InetSocketAddress(InetAddress.getByName("127.0.0.1"), port), 4)
    val boundPort = server.localPort

    synchronized(lock) {
      serverSocket = server
      tunnelRunning = true
    }

    Thread({
      acceptTunnelLoop(server)
    }, "cws-usb-tunnel-accept").apply {
      isDaemon = true
      start()
    }

    return mapOf(
      "port" to boundPort,
      "host" to "127.0.0.1",
      "transport" to "adb"
    )
  }

  private fun acceptTunnelLoop(server: ServerSocket) {
    while (true) {
      val active = synchronized(lock) { tunnelRunning && serverSocket === server }
      if (!active) break

      val accepted = try {
        server.accept()
      } catch (_: Throwable) {
        break
      }

      try {
        accepted.tcpNoDelay = true
      } catch (_: Throwable) {}

      val prev = synchronized(lock) {
        val old = clientSocket
        clientSocket = accepted
        old
      }
      try {
        prev?.close()
      } catch (_: Throwable) {}

      sendEvent(
        "onClientStateChanged",
        mapOf(
          "connected" to true,
          "transport" to "adb",
          "remote" to "127.0.0.1"
        )
      )

      Thread({
        readTunnelLoop(accepted)
      }, "cws-usb-tunnel-read").apply {
        isDaemon = true
        start()
      }
    }
  }

  private fun readTunnelLoop(socket: Socket) {
    val buf = ByteArray(4096)
    try {
      val input = socket.getInputStream()
      while (true) {
        val n = input.read(buf)
        if (n <= 0) break
        val slice = buf.copyOfRange(0, n)
        val encoded = Base64.encodeToString(slice, Base64.NO_WRAP)
        sendEvent("onTunnelData", mapOf("base64" to encoded))
      }
    } catch (_: Throwable) {
      // Socket closed
    } finally {
      var notifyDisconnect = false
      synchronized(lock) {
        if (clientSocket === socket) {
          clientSocket = null
          notifyDisconnect = true
        }
      }
      try {
        socket.close()
      } catch (_: Throwable) {}
      if (notifyDisconnect) {
        sendEvent(
          "onClientStateChanged",
          mapOf(
            "connected" to false,
            "transport" to "adb"
          )
        )
      }
    }
  }

  private fun writeTunnelBytes(bytes: ByteArray): Boolean {
    if (bytes.isEmpty()) return false
    val sock = synchronized(lock) { clientSocket } ?: return false
    return try {
      synchronized(sock) {
        val out = sock.getOutputStream()
        out.write(bytes)
        out.flush()
      }
      true
    } catch (_: Throwable) {
      false
    }
  }

  private fun stopTunnelInternal() {
    val (srv, cli) = synchronized(lock) {
      tunnelRunning = false
      val s = serverSocket
      val c = clientSocket
      serverSocket = null
      clientSocket = null
      Pair(s, c)
    }
    try {
      cli?.close()
    } catch (_: Throwable) {}
    try {
      srv?.close()
    } catch (_: Throwable) {}
  }
}
