# Wired USB Mode (`usbmuxd` & `ADB` Loopback Tunnel)

**Version 1.3.0 (build 21)** · [YSK Limited](https://ysk.hk) · [ysk.hk/products/ysk-cold-wallet-simulator](https://ysk.hk/products/ysk-cold-wallet-simulator)

Seeds are not absolutely safe. CWS is a simulator, not a secure element. Read [security.md](security.md) before you generate or import a secret.

## How it works

Stock iOS (XNU) and stock Android (SELinux) lock the phone's USB Device Controller descriptors (`VID/PID`) to the operating system. Store-compliant apps cannot reprogram the physical USB port into an arbitrary `0x2c97` (Ledger) or `0x1209` (Trezor / OneKey) USB HID gadget directly.

Instead, CWS 1.3.0 pairs a **native 64-byte USB HID device session on the phone** (`createUsbDeviceSession` in `@cws/sdk`) with a **loopback TCP tunnel (`127.0.0.1:21326`, `CWSU` framing)** carried over the physical USB cable to `CWS Proxy`:

- **iOS (`usbmuxd`)**: `CwsUsbGadgetModule.swift` binds an IPv4 loopback socket (`127.0.0.1:21326`, `INADDR_LOOPBACK`). `CWS Proxy` connects over the Lightning or USB-C cable through Apple's system `/var/run/usbmuxd` multiplexer (filtering out Wi-Fi sync devices) with zero Bluetooth and zero Local Network permission prompts.
- **Android (`ADB`)**: `CwsUsbGadgetModule.kt` binds `ServerSocket` on `127.0.0.1:21326`. `CWS Proxy` forwards an ephemeral local TCP port over USB via `adb forward tcp:0 tcp:21326`.
- **Desktop Virtual HID & `trezord`**: `CWS Proxy` mounts the virtual USB HID device (`IOHIDUserDevice` on macOS `CWS Proxy.app`, `/dev/uhid` on Linux `cws-proxy`) and passes 64-byte HID reports 1:1 to the phone. Trezor speaks native `0x3f 0x23 0x23` USB Protobuf (`handleUsbMessage`) and answers `http://127.0.0.1:21325` without requiring a 6-digit BLE THP pairing code.

## Quick start

1. Build and install the native phone app (`cd apps/mobile && npx expo prebuild && npx expo run:ios` or `npx expo run:android`).
2. Unlock CWS on the phone, select a test seed, switch to the **Wired USB** tab on the Device screen, and press **Start Wired USB**.
3. Connect the phone to your computer with a USB data cable (on Android, enable USB debugging).
4. Start `CWS Proxy`:
   - **Linux (`uhid`)**: run `cws-proxy` or `yarn proxy`, press **Start** at `http://127.0.0.1:8788`, and select `⚡ ... (iOS USB)` or `⚡ ... (Android USB)`.
   - **macOS (`CWS Proxy.app`)**: because the signed macOS app runs inside the App Sandbox, run `yarn usb-forward` in a terminal to bridge `usbmuxd` / `adb` onto `127.0.0.1:21326`, then press **Start** in `CWS Proxy.app` and pick the `⚡ ... (USB)` entry.
