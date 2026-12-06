import AppKit
import SwiftUI

@main
struct CWSProxyApp: App {
  @NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate
  @StateObject private var session = ProxySession()

  var body: some Scene {
    WindowGroup("CWS Proxy", id: "main") {
      ContentView(session: session)
        .onAppear { session.start() }
    }
    .windowResizability(.automatic)
    .defaultSize(width: 1280, height: 820)

    MenuBarExtra(
      "CWS Proxy",
      systemImage: session.running ? "antenna.radiowaves.left.and.right" : "cable.connector"
    ) {
      Text("CWS Proxy · \(session.radioMode)")
      if !session.connectedLabel.isEmpty {
        Text(session.connectedLabel)
      }
      Divider()
      Button(session.running ? "Stop Proxy / 停止代理" : "Start Proxy / 啟動代理") {
        session.start()
        session.requestToggle()
      }
      Button("Open Workbench / 開啟工作台") {
        session.start()
        showMainWindow()
      }
      .keyboardShortcut("o")
      Divider()
      Button("Quit CWS Proxy / 結束") {
        session.stop()
        NSApplication.shared.terminate(nil)
      }
      .keyboardShortcut("q")
    }
  }

  private func showMainWindow() {
    NSApplication.shared.activate(ignoringOtherApps: true)
    if let window = NSApplication.shared.windows.first(where: { $0.canBecomeMain }) {
      if window.isMiniaturized {
        window.deminiaturize(nil)
      }
      window.makeKeyAndOrderFront(nil)
    }
  }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
    !ProxySession.keepInMenuBarEnabled
  }
}
