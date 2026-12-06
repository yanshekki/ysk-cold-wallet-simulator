import { expect, type Page } from '@playwright/test';

export const PROXY_TAB_COPY = {
  en: { proxy: 'Proxy', lab: 'Testnet host', console: 'Console', settings: 'Settings' },
  'zh-HK': { proxy: '代理', lab: '測試網主機', console: '紀錄', settings: '設定' },
  es: { proxy: 'Proxy', lab: 'Host de testnet', console: 'Consola', settings: 'Ajustes' },
  ar: { proxy: 'الوكيل', lab: 'مضيف الشبكة التجريبية', console: 'وحدة التحكم', settings: 'الإعدادات' },
  pt: { proxy: 'Proxy', lab: 'Host de testnet', console: 'Console', settings: 'Definições' },
  id: { proxy: 'Proksi', lab: 'Host testnet', console: 'Konsol', settings: 'Pengaturan' },
  fr: { proxy: 'Proxy', lab: 'Hôte testnet', console: 'Console', settings: 'Réglages' },
  ja: { proxy: 'プロキシ', lab: 'テストネットホスト', console: 'コンソール', settings: '設定' },
  ru: { proxy: 'Прокси', lab: 'Хост тестнета', console: 'Консоль', settings: 'Настройки' },
  de: { proxy: 'Proxy', lab: 'Testnet-Host', console: 'Konsole', settings: 'Einstellungen' },
} as const;

export type ProxyE2eLang = keyof typeof PROXY_TAB_COPY;

export async function openSettingsPage(page: Page): Promise<void> {
  if (await page.getByTestId('pane-settings').isVisible()) {
    return;
  }
  const navSettings = page.getByTestId('nav-settings');
  if (await navSettings.isVisible()) {
    await navSettings.click();
  } else {
    await page.getByTestId('tab-settings').click();
  }
  await expect(page.getByTestId('pane-settings')).toBeVisible();
}

export async function openWorkbenchPane(
  page: Page,
  pane: 'proxy' | 'lab' | 'console' = 'proxy',
): Promise<void> {
  const navWorkbench = page.getByTestId('nav-workbench');
  if (await navWorkbench.isVisible()) {
    if (await page.getByTestId('pane-settings').isVisible()) {
      await navWorkbench.click();
    }
    return;
  }
  await page.getByTestId(`tab-${pane}`).click();
}

export async function setProxyLang(
  page: Page,
  id: ProxyE2eLang,
  opts?: { keepSettingsOpen?: boolean },
): Promise<void> {
  const wasSettings = await page.getByTestId('pane-settings').isVisible();
  await openSettingsPage(page);
  await page.getByTestId('lang-select').selectOption(id);
  if (!opts?.keepSettingsOpen && !wasSettings) {
    await openWorkbenchPane(page, 'proxy');
  }
}

export async function expectProxyTabs(page: Page, id: ProxyE2eLang): Promise<void> {
  const copy = PROXY_TAB_COPY[id];
  await expect(page.getByTestId('tab-proxy')).toHaveText(copy.proxy);
  await expect(page.getByTestId('tab-lab')).toHaveText(copy.lab);
  await expect(page.getByTestId('tab-console')).toContainText(copy.console);
  await expect(page.getByTestId('tab-settings')).toHaveText(copy.settings);
  await expect(page.locator('html')).toHaveAttribute('dir', id === 'ar' ? 'rtl' : 'ltr');
}
