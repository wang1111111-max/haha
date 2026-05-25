const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, ipcMain, globalShortcut, clipboard } = require('electron');
const { keyboard, Key } = require('@nut-tree/nut-js');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
const Claude = require('openai');
const features = require('./features');

let mainWindow = null;
let settingsWindow = null;
let selectedText = '';
let lastClipboardText = '';
let lastCopyTime = 0;
let copyTimer = null;
let monitoringStarted = false;
let startupTutorialShown = false;

const settingsPath = path.join(app.getPath('userData'), 'settings.json');

let settings = {
  apiKey: '',
  baseURL: 'https://api.deepseek.com/v1',
  autoStart: false,
  enabledFeatures: [],
  history: [],
  hideTutorial: false
};

function loadSettings() {
  try {
    if (fs.existsSync(settingsPath)) {
      const raw = fs.readFileSync(settingsPath, 'utf8');
      const saved = JSON.parse(raw);
      settings = {
        ...settings,
        ...saved
      };
    }
  } catch (error) {
    console.error('读取设置失败：', error);
  }
}

function saveSettings(newSettings) {
  settings = {
    ...settings,
    ...newSettings
  };

  try {
    fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2), 'utf8');
  } catch (error) {
    console.error('保存设置失败：', error);
  }
}

function addHistoryRecord(record) {
  const inputText = (record.inputText || '').trim();
  const outputText = (record.outputText || '').trim();
  if (!inputText || !outputText) return;

  const historyItem = {
    id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
    createdAt: new Date().toISOString(),
    featureId: record.featureId || '',
    featureLabel: record.featureLabel || '',
    inputText,
    outputText
  };

  const currentHistory = Array.isArray(settings.history) ? settings.history : [];
  settings.history = [historyItem, ...currentHistory].slice(0, 10);
  saveSettings({ history: settings.history });
}

function getHistory() {
  return Array.isArray(settings.history) ? settings.history : [];
}

function createClient() {
  if (!settings.apiKey) {
    return null;
  }

  return new Claude({
    apiKey: settings.apiKey,
    baseURL: settings.baseURL || 'https://api.deepseek.com/v1'
  });
}

loadSettings();
let client = createClient();

function createWindow() {
  if (mainWindow) return;

  mainWindow = new BrowserWindow({
    width: 380,
    height: 520,
    resizable: false,
    minimizable: false,
    maximizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    center: true,
    show: false,
    title: 'Windows AI文本助手',
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false
    }
  });

  mainWindow.loadFile('index.html');

  mainWindow.on('close', (event) => {
    if (app.isQuiting) return;
    event.preventDefault();
    mainWindow.webContents.send('window-close-request');
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function createSettingsWindow() {
  if (settingsWindow) {
    settingsWindow.show();
    settingsWindow.focus();
    return;
  }

  settingsWindow = new BrowserWindow({
    width: 460,
    height: 340,
    resizable: false,
    minimizable: false,
    maximizable: false,
    alwaysOnTop: true,
    center: true,
    title: '设置',
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false
    }
  });

  settingsWindow.loadFile('settings.html');

  settingsWindow.webContents.on('did-finish-load', () => {
    settingsWindow.webContents.send('load-settings', {
      apiKey: settings.apiKey,
      baseURL: settings.baseURL,
      autoStart: settings.autoStart
    });
  });

  settingsWindow.on('closed', () => {
    settingsWindow = null;
  });
}

function showWindow() {
  if (!mainWindow) {
    createWindow();
  }

  if (!mainWindow) return;

  mainWindow.showInactive();
  mainWindow.setAlwaysOnTop(true, 'screen-saver');
  mainWindow.webContents.send('clipboard-text', selectedText || lastClipboardText);
  if (!startupTutorialShown) {
    mainWindow.webContents.send('show-tutorial', { show: true });
    startupTutorialShown = true;
  } else {
    mainWindow.webContents.send('show-tutorial', { show: !settings.hideTutorial });
  }
}

function hideWindow() {
  if (mainWindow) {
    mainWindow.webContents.send('reset-ui');
    mainWindow.hide();
  }
  selectedText = '';
}

function toggleWindow() {
  if (!mainWindow) {
    createWindow();
    return;
  }

  if (mainWindow.isVisible()) {
    hideWindow();
  } else {
    showWindow();
  }
}

function startClipboardMonitor() {
  if (monitoringStarted) return;
  monitoringStarted = true;

  copyTimer = setInterval(() => {
    if (!app.isReady()) return;

    const currentText = clipboard.readText().trim();
    if (!currentText) return;

    if (currentText !== lastClipboardText) {
      const now = Date.now();
      const doubleCopy = now - lastCopyTime < 1000;

      lastClipboardText = currentText;
      lastCopyTime = now;

      if (doubleCopy) {
        selectedText = currentText;
        showWindow();
      }
    }
  }, 300);
}

ipcMain.handle('save-settings', async (event, newSettings) => {
  saveSettings(newSettings || {});
  client = createClient();

  app.setLoginItemSettings({
    openAtLogin: !!settings.autoStart,
    path: app.getPath('exe')
  });

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('settings-updated', {
      apiKey: settings.apiKey,
      baseURL: settings.baseURL,
      enabledFeatures: settings.enabledFeatures || [],
      hideTutorial: !!settings.hideTutorial
    });
    mainWindow.showInactive();
  }

  return { success: true };
});

ipcMain.handle('get-settings', async () => {
  return {
    apiKey: settings.apiKey,
    baseURL: settings.baseURL,
    enabledFeatures: settings.enabledFeatures || [],
    hideTutorial: !!settings.hideTutorial
  };
});

ipcMain.handle('get-features', async () => {
  return features.map(({ id, label, category, defaultEnabled, needsUserInstruction }) => ({
    id,
    label,
    category,
    defaultEnabled,
    needsUserInstruction
  }));
});

ipcMain.handle('get-history', async () => {
  return { history: getHistory() };
});

ipcMain.handle('open-settings', async () => {
  createSettingsWindow();
  return { success: true };
});

async function simulateAltTabAndPaste() {
  try {
    keyboard.config.autoDelayMs = 30;
    await keyboard.pressKey(Key.LeftAlt);
    await keyboard.pressKey(Key.Tab);
    await keyboard.releaseKey(Key.Tab);
    await keyboard.releaseKey(Key.LeftAlt);
    await sleep(450);
    await keyboard.pressKey(Key.LeftControl);
    await keyboard.pressKey(Key.V);
    await keyboard.releaseKey(Key.V);
    await keyboard.releaseKey(Key.LeftControl);
  } catch (error) {
    console.error('自动粘贴失败：', error);
    throw error;
  }
}

async function simulatePasteOnly() {
  try {
    keyboard.config.autoDelayMs = 30;
    await keyboard.pressKey(Key.LeftControl);
    await keyboard.pressKey(Key.V);
    await keyboard.releaseKey(Key.V);
    await keyboard.releaseKey(Key.LeftControl);
  } catch (error) {
    console.error('自动粘贴失败：', error);
    throw error;
  }
}

ipcMain.handle('replace-and-paste', async (event, { text }) => {
  try {
    const finalText = (text || '').trim();
    if (!finalText) {
      return { success: false, message: '没有可替换的内容。' };
    }

    clipboard.writeText(finalText);

    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.hide();
    }

    await new Promise((resolve) => setTimeout(resolve, 100));
    await simulateAltTabAndPaste();

    return { success: true };
  } catch (error) {
    console.error('replace-and-paste 失败：', error);
    try {
      await simulatePasteOnly();
      return { success: true, fallback: true };
    } catch (fallbackError) {
      console.error('fallback paste 失败：', fallbackError);
      return { success: false, message: fallbackError.message };
    }
  }
});

ipcMain.handle('quit-app', async () => {
  globalShortcut.unregisterAll();
  if (copyTimer) clearInterval(copyTimer);
  app.isQuiting = true;
  app.quit();
  return { success: true };
});



function getFeatureById(id) {
  return features.find((item) => item.id === id);
}

function buildPrompt(feature, sourceText, userInstruction = '') {
  if (!feature) return sourceText;

  if (feature.needsUserInstruction && userInstruction) {
    return `${feature.prompt}\n\n用户指令：${userInstruction}\n\n原文：\n${sourceText}`;
  }

  return `${feature.prompt}\n\n原文：\n${sourceText}`;
}

function sanitizeAiOutput(content) {
  if (!content) return '';

  let text = String(content).trim();

  text = text
    .replace(/^```[a-zA-Z]*\n?/, '')
    .replace(/\n?```$/, '')
    .replace(/^\s*(以下是|下面是|修改后的|结果如下|输出如下|处理结果：|修改结果：)[:：]?\s*/i, '');

  const lines = text.split(/\r?\n/).filter((line) => {
    const trimmed = line.trim();
    if (!trimmed) return true;

    return !/^(解释|说明|备注|分析|建议|提示|注意|如下|结果如下|修改说明|处理说明)[:：]/.test(trimmed);
  });

  return lines.join('\n').trim();
}

ipcMain.handle('send-to-ai', async (event, { action, text, originalText, userInstruction }) => {
  if (!settings.apiKey) {
    return '请先点击“设置”填写 API Key。';
  }

  const sourceText = (originalText || '').trim();
  const requestText = (text || '').trim();
  const feature = getFeatureById(action);
  const prompt = buildPrompt(feature, sourceText, userInstruction || requestText);


  try {
    const response = await client.chat.completions.create({
      model: 'deepseek-chat',
      messages: [
        {
          role: 'user',
          content: prompt
        }
      ]
    });

    const rawContent = response.choices?.[0]?.message?.content || '';
    const cleanedContent = sanitizeAiOutput(rawContent);
    addHistoryRecord({
      featureId: action,
      featureLabel: feature?.label || action,
      inputText: sourceText,
      outputText: cleanedContent || 'AI 没有返回内容。'
    });
    return cleanedContent || 'AI 没有返回内容。';
  } catch (error) {
    console.error('DeepSeek 请求失败：', error);
    return `请求失败：${error.message}`;
  }
});

app.whenReady().then(() => {
  createWindow();
  startClipboardMonitor();
  showWindow();

  const registered = globalShortcut.register('Control+Space', () => {
    toggleWindow();
  });

  if (!registered) {
    console.log('快捷键注册失败，请尝试更换快捷键。');
  }
});

app.on('window-all-closed', (event) => {
  event.preventDefault();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  } else {
    showWindow();
  }
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  if (copyTimer) clearInterval(copyTimer);
});