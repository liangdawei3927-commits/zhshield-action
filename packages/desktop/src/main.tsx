import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { I18nProvider } from './i18n';
import { ToastProvider } from './components/ui/Toast';
import { NotificationProvider } from './contexts/NotificationContext';
import { ThemeProvider } from './contexts/ThemeContext';
import { ErrorBoundary } from './components/ErrorBoundary';
import { applyStoredTheme } from './hooks/useTheme';
import './index.css';

// 主题必须在 React 渲染之前落到 <html data-theme>：晚一步，深色系统下首帧就是浅色。
// 放在这里而不是某个面板组件的 effect 里 —— 那两个工作区里只有一个会渲染设置侧栏。
applyStoredTheme();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      {/* 主题挂在应用根部：盾侧与 Agent 侧共用同一份，不随换壳丢失 */}
      <ThemeProvider>
        <I18nProvider>
          <ToastProvider>
            <NotificationProvider>
              <App />
            </NotificationProvider>
          </ToastProvider>
        </I18nProvider>
      </ThemeProvider>
    </ErrorBoundary>
  </React.StrictMode>,
);
