import { describe, expect, it } from 'vitest';
import { matchUsbmuxdSerial, parseAdbUsbSerials } from './usbMux';

describe('usb mux selection', () => {
  it('does not fall back to the first iOS device when the serial is missing', () => {
    const devices = [
      { serialNumber: 'AAA', deviceId: 1, connectionType: 'USB' },
      { serialNumber: 'BBB', deviceId: 2, connectionType: 'USB' },
    ];
    expect(matchUsbmuxdSerial(devices, 'BBB')?.deviceId).toBe(2);
    expect(matchUsbmuxdSerial(devices, 'CCC')).toBeUndefined();
    expect(matchUsbmuxdSerial(devices, '')).toBeUndefined();
  });

  it('keeps only ADB rows marked as a USB transport', () => {
    const stdout = [
      'List of devices attached',
      'SERIALUSB device usb:1-1 product:Pixel',
      '192.168.1.8:5555 device product:Pixel',
      'emulator-5554 device product:sdk',
      'offlineusb unauthorized',
    ].join('\n');
    expect(parseAdbUsbSerials(stdout)).toEqual(['SERIALUSB']);
  });
});
