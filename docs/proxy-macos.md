# Build CWS Proxy on macOS

**YSK Limited** · [ysk.hk/products/ysk-cold-wallet-simulator](https://ysk.hk/products/ysk-cold-wallet-simulator)

CWS Proxy bundle `hk.ysk.cws.proxy` · version **1.3.0 (build 21)**

Seeds are not absolutely safe. The proxy forwards bytes. Signing stays on the phone. Read [security.md](security.md) before you use a secret.

## What this builds

A local **Debug** `CWS Proxy.app` for Apple silicon. On macOS, virtual HID is this signed app.

`yarn proxy` starts the Node daemon. It does not create a macOS virtual HID device. `apps/proxy/src/main.ts` says the same thing.

## Direct `.dmg` installer & Mac App Store status

For end-users on Apple silicon (macOS 13.0 or later), download the Developer ID signed and Apple-notarized Direct installer from [GitHub Release v1.3.0 (`CWS-Proxy-1.3.0-arm64.dmg`)](https://github.com/yanshekki/ysk-cold-wallet-simulator/releases/download/v1.3.0/CWS-Proxy-1.3.0-arm64.dmg) (SHA-256 `0b2ac7a65d800ee7c91ebd1824b9d6b35bc736a9de4272ef47f3f657d0e61542`). CWS Proxy is listed on the [Mac App Store](https://apps.apple.com/us/app/cold-wallet-simulator-proxy/id6828389795) as **Cold Wallet Simulator Proxy**. Apple currently reports that listing as version 1.1.19; it is not the GitHub 1.3.0 installer. The remainder of this page covers building from source.

Screenshot sets for the Mac App Store listing live in [store/cws-proxy-macos/README.md](store/cws-proxy-macos/README.md). They are not a packaged build.

## Prerequisites

- An Apple silicon Mac. `apps/proxy/macos/xcode-app.sh` sets `ARCHS=arm64` and `ONLY_ACTIVE_ARCH=YES`.
- The Xcode project’s deployment target is macOS 13.0.
- Full Xcode. The script sets `DEVELOPER_DIR` to `/Applications/Xcode.app/Contents/Developer` unless you have already set `DEVELOPER_DIR`.
- Node.js on `PATH`, 22 or newer. The Ubuntu package pins Node.js 24.22.2. This macOS script does not. `apps/proxy/macos/CWSProxy/bundle-proxy.sh` copies whichever `node` it finds into the app.
- `python3`. The bundle script uses it to resolve the real Node binary.
- Yarn 1.22.22, the `packageManager` in the root `package.json`, via Corepack.
- Rust and Cargo. `yarn workspace @cws/native-proxy build` runs `napi build --platform --release`. There is no `rust-toolchain` file.
- A `yarn` install at the repo root, so `node_modules/esbuild` exists. The bundle script stops if esbuild is missing.
- Apple signing for the team already set in the Xcode project (`DEVELOPMENT_TEAM` `K897VVZW77`) when you build the committed project. Signing style is Automatic. Hardened runtime is on. A fork replaces that team. See [CONTRIBUTING.md](../CONTRIBUTING.md). Do not commit a provisioning profile, a certificate, or a password. `CWS_CODESIGN_IDENTITY` is an optional override in `xcode-app.sh`.
- The app entitlement file `apps/proxy/macos/CWSProxy/CWSProxy/CWSProxy.entitlements` includes `com.apple.developer.hid.virtual.device`. Virtual HID needs that entitlement. If signing fails, the failure is the Apple team or the entitlement. `yarn proxy` is not a substitute on macOS.

## Commands

From the repository root:

```bash
corepack enable && corepack prepare yarn@1.22.22 --activate
yarn
yarn workspace @cws/native-proxy build
yarn workspace @cws/proxy app
open "apps/proxy/macos/CWSProxy/DerivedData/Build/Products/Debug/CWS Proxy.app"
```

`yarn workspace @cws/proxy app` is `bash macos/xcode-app.sh` from `apps/proxy` (`apps/proxy/package.json`). The same script directly:

```bash
bash apps/proxy/macos/xcode-app.sh
```

The script changes to `apps/proxy` and runs `xcodebuild` on `macos/CWSProxy/CWSProxy.xcodeproj`, scheme `CWS Proxy`, configuration **Debug**, destination `generic/platform=macOS`, derived data `macos/CWSProxy/DerivedData`.

The shared scheme is `apps/proxy/macos/CWSProxy/CWSProxy.xcodeproj/xcshareddata/xcschemes/CWS Proxy.xcscheme`. Its Archive action is Release.

For **Direct Distribution (`.dmg` signed with `Developer ID Application` + Apple Notarization, without App Sandbox)** so Wired USB connects directly to `/var/run/usbmuxd` and `adb` without `yarn usb-forward`:

```bash
# Local Debug build without App Sandbox:
CWS_DIRECT=1 yarn workspace @cws/proxy app

# Release archive + Developer ID export (uses CWSProxy-Direct.entitlements & node-direct.entitlements):
yarn workspace @cws/proxy archive:direct
yarn workspace @cws/proxy release:dmg

# Package a notarized CWS Proxy.app into apps/proxy/dist/CWS-Proxy-1.3.0-arm64.dmg:
yarn workspace @cws/proxy dmg "/path/to/Notarized/CWS Proxy.app"
```

The Xcode run script calls `$SRCROOT/bundle-proxy.sh`. `SRCROOT` is `apps/proxy/macos/CWSProxy`, so the file is `apps/proxy/macos/CWSProxy/bundle-proxy.sh`. That script:

- copies the `node` binary from `PATH` into the app
- bundles `apps/proxy/src/main.ts` with esbuild to `proxy/main.cjs`, externalising `@cws/native-proxy`
- copies `packages/native-proxy` (`index.js`, `package.json`, and every `*.node`)
- copies `apps/proxy/ui/*`
- codesigns the bundled Node binary and the native addon when Xcode provides an identity

If `packages/native-proxy` has no `*.node`, the script exits and tells you to run `yarn workspace @cws/native-proxy build`.

## Where the app is

```text
apps/proxy/macos/CWSProxy/DerivedData/Build/Products/Debug/CWS Proxy.app
```

`apps/proxy/macos/CWSProxy/DerivedData/` is gitignored. Cleaning Derived Data deletes this build.

Bundle id `hk.ysk.cws.proxy`. Display name CWS Proxy. `Info.plist` is `apps/proxy/macos/Info.plist` (and `NodeInfo.plist` for the bundled Node helper). Marketing version 1.3.0 and build 21 come from the Xcode project. The phone app is 1.3.0 (build 21).

## Applications

The build script does not copy the app to `/Applications`. `/Applications` appears in `xcode-app.sh` only as the default location of Xcode.

To keep the app after a Derived Data clean, copy it yourself:

```bash
cp -R "apps/proxy/macos/CWSProxy/DerivedData/Build/Products/Debug/CWS Proxy.app" /Applications/
open "/Applications/CWS Proxy.app"
```

System Settings → Privacy & Security → Bluetooth must allow that copy of CWS Proxy.

## How it runs

The window is a full-bleed WebKit view of the **Precision Bench Unified Studio** (`http://127.0.0.1:8788/?native=1`), with a localized single-row top instrument bar (`Start`/`Stop`, live session timer, radio badge, and **`Workbench ⇄ ⚙ Settings`** toggle) and a macOS system **`MenuBarExtra`** icon for quick background control. On desktop (`>= 1024px`), all three columns (simulated hardware mirror & Bluetooth picker, Testnet host & custom raw APDU sender, and real-time decoded protocol console) sit side by side without redundant tabs, while low-frequency preferences, Environment Doctor checks, Browser WebHID self-tests, and technical UUID/VID/PID specs live in the dedicated **`⚙ Settings`** page.

`NodeProcess.swift` prefers port **8788** with `CWS_NO_OPEN=1`; if another non-CWS process already occupies `8788`, it leaves that process untouched and selects the next free localhost port (`8789..8799`). Local IPC between Swift (`HidServer` / `BleServer`) and Node uses per-PID `0600` Unix domain sockets (`/tmp/cws-<uid>-<pid>-*.sock`) authenticated by a per-launch `CWS_IPC_TOKEN`.

A browser on the same machine can open `http://127.0.0.1:8788` (for example in Chrome or Edge to run the built-in **Browser WebHID Self-Test**).

The `--ui-port` flag belongs to `cws-proxy` and `yarn proxy`, the Linux and Windows daemon.

## First session

Press Start in the top HUD (or enable **Auto-start scan on launch** in `⚙ Settings`). The page lists nearby CWS phones over Bluetooth (with visual RSSI signal bars, advertised name, model badge, and Bluetooth id) as well as cabled **Wired USB** phones (`⚡ ... (USB)`). Choose one phone to lock onto it, and optionally save an alias bookmark for 1-click switching.

For **Wired USB** (`usbmuxd` on iOS, `ADB` on Android; see [wired-usb.md](wired-usb.md)), start **Wired USB** on the phone and plug in the USB data cable:
- In a **Direct `.dmg` (non-sandboxed)** build (`CWS_DIRECT=1` or `release:dmg`), `CWS Proxy.app` detects `⚡ ... (iOS USB)` and `⚡ ... (Android USB)` directly with no terminal command.
- In a **sandboxed** build (`APP_SANDBOX_CONTAINER_ID` set), run `yarn usb-forward` in a macOS terminal so the sandboxed app reaches the USB mux on `127.0.0.1:21326`, then pick the `⚡ ... (USB)` entry.

The lock file is `~/Library/Application Support/CWS Proxy/ble-lock.json` and persistent preferences/bookmarks live in `~/Library/Application Support/CWS Proxy/proxy-settings.json` (`0600`). Neither file stores a seed. If the phone changes its address, or macOS issues a new peripheral id, pick the phone again.

With no lock file, `cws-proxy --no-ui` still connects to the highest-ranked advertiser. The macOS app uses the page, not `--no-ui`.

The proxy only forwards bytes. Signing stays on the phone. Seeds are not absolutely safe.

## What this build is not

- It is not a Mac App Store archive, and it is not a notarized Release upload.
- It is not the Ubuntu package. That path is `yarn workspace @cws/proxy deb`, which runs `bash apps/proxy/linux/build-deb.sh`.
- It is not `apps/proxy/macos/pack.sh`. That script writes `apps/proxy/dist/CWS Proxy.app` and requires `CWS_CODESIGN_IDENTITY` and `CWS_PROFILE`. It is a separate packager. `yarn workspace @cws/proxy app` does not run it.

## Related pages

- [wired-usb.md](wired-usb.md)
- [security.md](security.md)
- [store/README.md](store/README.md)
- [releases/1.3.0.md](releases/1.3.0.md)
- [releases/1.2.1.md](releases/1.2.1.md)
- [releases/1.1.12.md](releases/1.1.12.md)
- [releases/1.1.9.md](releases/1.1.9.md)
- [releases/1.1.7.md](releases/1.1.7.md)
- [releases/1.1.6.md](releases/1.1.6.md)
- [releases/1.1.4.md](releases/1.1.4.md)
- [../README.md](../README.md)

## 繁體中文（香港）

**YSK Limited** · [ysk.hk/products/ysk-cold-wallet-simulator](https://ysk.hk/products/ysk-cold-wallet-simulator)

CWS Proxy 套件識別碼 `hk.ysk.cws.proxy` · 版本 **1.3.0（組建編號 21）**

種子並非絕對安全。代理程式只轉送位元組。簽署留在手機上。使用秘密資料之前，請先閱讀 [security.md](security.md)。

### 這個指令組建甚麼

一個給 Apple silicon 使用的本機 **Debug** `CWS Proxy.app`。在 macOS，虛擬 HID 是這個已簽署的應用程式。

`yarn proxy` 啟動的是 Node 守護行程。它不會建立 macOS 虛擬 HID 裝置。`apps/proxy/src/main.ts` 亦如此說明。

### 官網直裝 `.dmg` 與 Mac App Store 狀態

Apple silicon（macOS 13.0 或更新）一般用戶可直接從 [GitHub Release v1.3.0 下載 `CWS-Proxy-1.3.0-arm64.dmg`](https://github.com/yanshekki/ysk-cold-wallet-simulator/releases/download/v1.3.0/CWS-Proxy-1.3.0-arm64.dmg)（已完成 Developer ID 簽署及 Apple 公證，SHA-256 `0b2ac7a65d800ee7c91ebd1824b9d6b35bc736a9de4272ef47f3f657d0e61542`）。CWS Proxy 亦已於 [Mac App Store](https://apps.apple.com/hk/app/%E5%86%B7%E9%8C%A2%E5%8C%85%E6%A8%A1%E6%93%AC%E5%99%A8%E6%A9%8B%E6%8E%A5/id6828389795) 上架，名稱為「冷錢包模擬器橋接」。Apple 目前顯示該商店版本為 1.1.19，並非上文的 GitHub 1.3.0 安裝映像。下文說明如何從原始碼組建及打包。

Mac App Store 上架所用的截圖見 [store/cws-proxy-macos/README.md](store/cws-proxy-macos/README.md)。那些圖不是已封裝的組建。

### 所需環境

- Apple silicon Mac。`apps/proxy/macos/xcode-app.sh` 設定 `ARCHS=arm64` 及 `ONLY_ACTIVE_ARCH=YES`。
- Xcode 專案的部署目標是 macOS 13.0。
- 完整的 Xcode。除非你已設定 `DEVELOPER_DIR`，指令稿會把 `DEVELOPER_DIR` 設為 `/Applications/Xcode.app/Contents/Developer`。
- `PATH` 上有 Node.js，22 或更新。Ubuntu 套件固定使用 Node.js 24.22.2。這條 macOS 指令稿沒有固定版本。`apps/proxy/macos/CWSProxy/bundle-proxy.sh` 會把找到的那個 `node` 複製進應用程式。
- `python3`。打包指令稿用它解析 Node 二進位檔的真實路徑。
- Yarn 1.22.22，即根目錄 `package.json` 的 `packageManager`，經 Corepack 啟用。
- 在版本庫根目錄執行過 `yarn`，使 `node_modules/esbuild` 存在。找不到 esbuild 時，打包指令稿會停止。
- Rust 與 Cargo。`yarn workspace @cws/native-proxy build` 執行 `napi build --platform --release`。版本庫沒有 `rust-toolchain` 檔。
- 組建版本庫內的專案時，使用 Xcode 專案已設定的團隊（`DEVELOPMENT_TEAM` 為 `K897VVZW77`）。簽署方式是 Automatic，並開啟 hardened runtime。分叉若自行簽署，須更換該團隊。見 [CONTRIBUTING.md](../CONTRIBUTING.md)。請勿提交描述檔、證書或密碼。`CWS_CODESIGN_IDENTITY` 是 `xcode-app.sh` 的可選覆蓋。
- 權限檔 `apps/proxy/macos/CWSProxy/CWSProxy/CWSProxy.entitlements` 包含 `com.apple.developer.hid.virtual.device`。虛擬 HID 需要這項 entitlement。若簽署失敗，原因是 Apple 團隊或該 entitlement。在 macOS 上，`yarn proxy` 不能代替這個應用程式。

### 指令

在版本庫根目錄：

```bash
corepack enable && corepack prepare yarn@1.22.22 --activate
yarn
yarn workspace @cws/native-proxy build
yarn workspace @cws/proxy app
open "apps/proxy/macos/CWSProxy/DerivedData/Build/Products/Debug/CWS Proxy.app"
```

`yarn workspace @cws/proxy app` 即 `apps/proxy/package.json` 裡的 `bash macos/xcode-app.sh`。直接執行同一指令稿：

```bash
bash apps/proxy/macos/xcode-app.sh
```

指令稿會進入 `apps/proxy`，對 `macos/CWSProxy/CWSProxy.xcodeproj` 執行 `xcodebuild`，scheme 是 `CWS Proxy`，組態是 **Debug**，目標是 `generic/platform=macOS`，derived data 是 `macos/CWSProxy/DerivedData`。

共享 scheme 在 `apps/proxy/macos/CWSProxy/CWSProxy.xcodeproj/xcshareddata/xcschemes/CWS Proxy.xcscheme`。它的 Archive 動作是 Release。

若要組建 **官網直裝公證版 `.dmg`（以 `Developer ID Application` 簽署及 Apple 公證、關閉 App Sandbox）**，使有線 USB 模式可直接存取 `/var/run/usbmuxd` 與 `adb` 而無須執行 `yarn usb-forward`：

```bash
# 本機非沙盒 Debug 組建：
CWS_DIRECT=1 yarn workspace @cws/proxy app

# Release 封存及 Developer ID 匯出（採用 CWSProxy-Direct.entitlements 與 node-direct.entitlements）：
yarn workspace @cws/proxy archive:direct
yarn workspace @cws/proxy release:dmg

# 將已完成 Apple 公證的 CWS Proxy.app 封裝為 apps/proxy/dist/CWS-Proxy-1.3.0-arm64.dmg：
yarn workspace @cws/proxy dmg "/path/to/Notarized/CWS Proxy.app"
```

Xcode 的 run script 呼叫 `$SRCROOT/bundle-proxy.sh`。`SRCROOT` 是 `apps/proxy/macos/CWSProxy`，所以檔案是 `apps/proxy/macos/CWSProxy/bundle-proxy.sh`。該指令稿會：

- 把 `PATH` 上的 `node` 複製進應用程式
- 用 esbuild 把 `apps/proxy/src/main.ts` 打包成 `proxy/main.cjs`，並把 `@cws/native-proxy` 留在套件之外
- 複製 `packages/native-proxy`（`index.js`、`package.json`，以及每一個 `*.node`）
- 複製 `apps/proxy/ui/*`
- 當 Xcode 提供簽署身份時，簽署內置的 Node 二進位檔與原生附加元件

若 `packages/native-proxy` 沒有 `*.node`，指令稿會停止，並提示先執行 `yarn workspace @cws/native-proxy build`。

### 應用程式的位置

```text
apps/proxy/macos/CWSProxy/DerivedData/Build/Products/Debug/CWS Proxy.app
```

`apps/proxy/macos/CWSProxy/DerivedData/` 已列入 gitignore。清除 Derived Data 會刪除這個組建。

套件識別碼 `hk.ysk.cws.proxy`。顯示名稱 CWS Proxy。`Info.plist` 位於 `apps/proxy/macos/Info.plist`（內置 Node 輔助程式為 `NodeInfo.plist`）。行銷版本 1.3.0 與組建編號 21 來自 Xcode 專案。手機應用程式同為 1.3.0（組建編號 21）。

### 「應用程式」資料夾

組建指令稿不會把應用程式複製到 `/Applications`。`xcode-app.sh` 提到 `/Applications`，只是因為 Xcode 的預設位置在那裡。

若要在清除 Derived Data 之後仍保留應用程式，請自行複製：

```bash
cp -R "apps/proxy/macos/CWSProxy/DerivedData/Build/Products/Debug/CWS Proxy.app" /Applications/
open "/Applications/CWS Proxy.app"
```

系統設定 → 私隱與保安 → 藍牙必須允許這一份 CWS Proxy。

### 如何運行

視窗為滿版 **Precision Bench 統一工作台** WebKit 檢視（預設載入 `http://127.0.0.1:8788/?native=1`），頂部單行狀態列整合本地化「開始／停止」、連線計時、無線電狀態及 **「工作台 ⇄ ⚙ 設定」** 切換，並於 macOS 頂部選單列提供 **`MenuBarExtra`** 常駐控制圖示。在桌面寬度（`>= 1024px`）下，模擬硬體螢幕與藍牙選擇器、測試網主機與自訂原始 APDU 發送器、以及即時語意解碼協議監視器三欄並排同屏顯示，免除冗餘分頁列；語言選單、字體與緩衝上限、自動連線、底層 UUID／VID／PID 規格、環境權限健檢（Environment Doctor）與瀏覽器 WebHID 實測則集中收納於獨立 **「⚙ 設定」** 專頁。

`NodeProcess.swift` 優先綁定 **8788** 埠（附 `CWS_NO_OPEN=1`）；若 `8788` 已被其他非 CWS 程式佔用，不會終止該外部行程，而會自動改綁下一個可用本機埠號（`8789..8799`）。Swift（`HidServer`／`BleServer`）與 Node 之間的本機通訊採用依 PID 隔離且權限為 `0600` 的 Unix Domain Socket（`/tmp/cws-<uid>-<pid>-*.sock`），並以單次啟動隨機權杖 `CWS_IPC_TOKEN` 驗證。

同一部電腦上的 Chrome 或 Edge 瀏覽器亦可開啟 `http://127.0.0.1:8788`，直接使用設定頁內的「瀏覽器 WebHID 實測」驗證虛擬 USB 裝置識別狀態。

`--ui-port` 旗標屬於 Linux 與 Windows 守護行程 `cws-proxy` 及 `yarn proxy`。

### 第一次使用

於頂部狀態列按下「開始」（或於「⚙ 設定」開啟「啟動程式時自動開始掃描及重連」）。左欄會列出附近的藍牙 CWS 電話（顯示訊號格數 RSSI、廣播名稱、型號標籤與藍牙識別碼）及有線連接的 **USB 有線** 電話（`⚡ ... (USB)`）。選擇一部電話即可鎖定連線，並可加入常用電話書籤以便日後一鍵切換。

若使用 **有線 USB 模式**（iOS `usbmuxd`、Android `ADB`；詳見 [wired-usb.md](wired-usb.md)），請先在手機開啟「USB 有線」並按下「啟動有線 USB 模擬」，再插上 USB 資料線：
- **官網直裝 `.dmg` 非沙盒版**（`CWS_DIRECT=1` 或 `release:dmg`）：`CWS Proxy.app` 會直接偵測 `⚡ ... (iOS USB)` 及 `⚡ ... (Android USB)`，無須執行任何終端機指令。
- **沙盒版組建**（設有 `APP_SANDBOX_CONTAINER_ID`）：請於 macOS 終端機執行 `yarn usb-forward` 將 USB 多工器轉發至 `127.0.0.1:21326`，再於清單選取 `⚡ ... (USB)`。

鎖定檔位於 `~/Library/Application Support/CWS Proxy/ble-lock.json`，偏好設定與書籤檔位於 `~/Library/Application Support/CWS Proxy/proxy-settings.json`（權限均為 `0600`），兩者均不含種子。若電話更換位址，或 macOS 發出新的周邊識別碼，請重新選取電話。

沒有鎖定檔時，`cws-proxy --no-ui` 仍會連接排名最高的廣播。macOS 應用程式使用頁面，不用 `--no-ui`。

代理程式只轉送位元組。簽署留在手機上。種子並非絕對安全。

### 這個組建不是甚麼

- 它不是 Mac App Store 封存，也不是已公證的 Release 上載。
- 它不是 Ubuntu 套件。那條路徑是 `yarn workspace @cws/proxy deb`，亦即 `bash apps/proxy/linux/build-deb.sh`。
- 它不是 `apps/proxy/macos/pack.sh`。該指令稿寫出 `apps/proxy/dist/CWS Proxy.app`，並要求環境變數 `CWS_CODESIGN_IDENTITY` 與 `CWS_PROFILE`。它是另一個打包程式。`yarn workspace @cws/proxy app` 不會執行它。

### 相關頁面

- [wired-usb.md](wired-usb.md)
- [security.md](security.md)
- [store/README.md](store/README.md)
- [releases/1.3.0.md](releases/1.3.0.md)
- [releases/1.2.1.md](releases/1.2.1.md)
- [releases/1.1.12.md](releases/1.1.12.md)
- [releases/1.1.9.md](releases/1.1.9.md)
- [releases/1.1.7.md](releases/1.1.7.md)
- [releases/1.1.6.md](releases/1.1.6.md)
- [releases/1.1.4.md](releases/1.1.4.md)
- [../README.md](../README.md)
