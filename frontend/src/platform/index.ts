/**
 * 平台差异都在这里。界面代码只调用 platform.xxx，不直接碰浏览器专属的系统功能，
 * 以后的 Tauri 桌面端、Capacitor 手机端各写一个实现替换掉 web 即可。
 */
export interface Platform {
  kind: 'web' | 'desktop' | 'mobile';
  pickFiles(opts: { accept: string[]; multiple: boolean }): Promise<File[]>;
  pickDirectory?(): Promise<string | null>;
  notify(title: string, body: string): Promise<void>;
  store: {
    get(key: string): Promise<string | null>;
    set(key: string, value: string): Promise<void>;
  };
  /** 后端地址。空字符串 = 与页面同源（开发时由 Vite 代理到 8700）。 */
  defaultBackendUrl(): Promise<string>;
}

const webPlatform: Platform = {
  kind: 'web',

  pickFiles({ accept, multiple }) {
    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = accept.join(',');
      input.multiple = multiple;
      input.onchange = () => resolve(Array.from(input.files ?? []));
      input.click();
    });
  },

  async notify(title, body) {
    if (!('Notification' in window)) return;
    if (Notification.permission === 'default') await Notification.requestPermission();
    if (Notification.permission === 'granted' && document.hidden) new Notification(title, { body });
  },

  store: {
    async get(key) {
      try {
        return localStorage.getItem(`flipbook:${key}`);
      } catch {
        return null;
      }
    },
    async set(key, value) {
      try {
        localStorage.setItem(`flipbook:${key}`, value);
      } catch {
        /* 无痕模式等情况下存不了，忽略 */
      }
    },
  },

  async defaultBackendUrl() {
    return '';
  },
};

export const platform: Platform = webPlatform;
