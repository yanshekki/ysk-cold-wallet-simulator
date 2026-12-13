import AppKit
import SwiftUI
import WebKit

struct ContentView: View {
  @ObservedObject var session: ProxySession

  var body: some View {
    ZStack {
      Color(red: 7 / 255, green: 8 / 255, blue: 10 / 255).ignoresSafeArea()
      if let message = session.errorMessage {
        VStack(spacing: 12) {
          Text(message)
            .font(.system(.body, design: .monospaced))
            .foregroundStyle(Color(red: 244 / 255, green: 63 / 255, blue: 94 / 255))
            .multilineTextAlignment(.center)
            .padding(.horizontal, 24)
          Button("Retry / 重試") {
            session.restart()
          }
          .buttonStyle(.borderedProminent)
        }
      } else if session.ready, let url = session.uiURL {
        WebView(url: nativeURL(url))
      } else {
        ProgressView("Starting CWS Proxy…")
          .font(.system(.caption, design: .monospaced))
          .foregroundStyle(Color(red: 139 / 255, green: 155 / 255, blue: 176 / 255))
      }
    }
    .frame(minWidth: 520, minHeight: 680)
  }
}

private func nativeURL(_ url: URL) -> URL {
  var parts = URLComponents(url: url, resolvingAgainstBaseURL: false) ?? URLComponents()
  var items = parts.queryItems ?? []
  if items.contains(where: { $0.name == "native" }) == false {
    items.append(URLQueryItem(name: "native", value: "1"))
  }
  parts.queryItems = items
  return parts.url ?? url
}

struct WebView: NSViewRepresentable {
  let url: URL

  func makeNSView(context: Context) -> ProxyWebView {
    let view = ProxyWebView(frame: .zero)
    view.setValue(true, forKey: "drawsBackground")
    view.wantsLayer = true
    view.layer?.isOpaque = true
    view.underPageBackgroundColor = NSColor(red: 7 / 255, green: 8 / 255, blue: 10 / 255, alpha: 1)
    #if DEBUG
    if #available(macOS 13.3, *) {
      view.isInspectable = true
    }
    #endif
    view.load(URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData))
    return view
  }

  func updateNSView(_ view: ProxyWebView, context: Context) {
    if view.url != url {
      view.load(URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData))
    }
  }
}

final class ProxyWebView: WKWebView {
  override var isOpaque: Bool { true }

  override func acceptsFirstMouse(for event: NSEvent?) -> Bool {
    true
  }
}
