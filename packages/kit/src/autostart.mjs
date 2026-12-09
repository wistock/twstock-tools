// 開機自動啟動：Windows 工作排程器／macOS launchd／Linux systemd --user
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

// 由服務管理器啟動時設這個變數：設定頁「重新啟動」會 exit 42，讓管理器重開，而不是自己在背景另開一份。
export const SUPERVISED_ENV = 'STOCKTOOLS_SUPERVISED';

const xml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);

/** Windows：工作排程器呼叫的 cmd 檔（exit 42 就重跑） */
export const windowsCmd = ({ dir, node, entry }) =>
  `@echo off\r\nchcp 65001 >nul\r\ncd /d "${dir}"\r\nset ${SUPERVISED_ENV}=1\r\n:run\r\n"${node}" ${entry}\r\nif %errorlevel%==42 goto run\r\n`;

/** macOS：LaunchAgent（非 0 結束就重開，所以 exit 42 會被重啟） */
export const launchdPlist = ({ label, dir, node, entry }) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>\n<key>Label</key><string>${xml(label)}</string>\n<key>ProgramArguments</key><array><string>${xml(node)}</string><string>${xml(entry)}</string></array>\n<key>WorkingDirectory</key><string>${xml(dir)}</string>\n<key>EnvironmentVariables</key><dict><key>${SUPERVISED_ENV}</key><string>1</string></dict>\n<key>RunAtLoad</key><true/>\n<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>\n</dict></plist>\n`;

/** Linux：systemd --user（Restart=on-failure，exit 42 算失敗會被重啟；完全關閉是 exit 0 不重啟） */
export const systemdUnit = ({ title, dir, node, entry }) =>
  `[Unit]\nDescription=${title}\nAfter=network-online.target\n\n[Service]\nWorkingDirectory=${dir}\nExecStart=${node} ${entry}\nEnvironment=${SUPERVISED_ENV}=1\nRestart=on-failure\nRestartSec=3\n\n[Install]\nWantedBy=default.target\n`;

/** @param app {id, title, dir, entry}；cmd 'install'|'remove'；dry 只列出不執行 */
export function autostart(cmd, { id, title = id, dir, entry = 'server.mjs' }, { dry = false } = {}) {
  if (!['install', 'remove'].includes(cmd)) throw new Error('用法：install|remove [--dry]');
  const node = process.execPath;
  const home = os.homedir();
  let failed = false;
  const run = (c, a) => {
    console.log('$', c, a.join(' '));
    if (dry) return;
    try {
      execFileSync(c, a, { stdio: 'inherit' });
    } catch (e) {
      failed = true;
      console.log(`⚠ 指令失敗：${String(e.message).split('\n')[0]}`);
    }
  };
  const put = (f, text, encoding = 'utf8') => {
    console.log('寫入', f);
    if (dry) return console.log(text);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, text, encoding);
  };
  const remove = (f) => {
    console.log('刪除', f);
    if (!dry) fs.rmSync(f, { force: true });
  };

  if (process.platform === 'win32') {
    const bat = path.join(dir, 'data', 'autostart.cmd');
    const vbs = path.join(dir, 'data', 'autostart.vbs');
    if (cmd === 'install') {
      // 路徑常含中文：cmd 檔先切 UTF-8；VBS 只認 UTF-16
      put(bat, windowsCmd({ dir, node, entry }));
      put(vbs, `﻿CreateObject("WScript.Shell").Run Chr(34) & "${bat}" & Chr(34), 0, False\r\n`, 'utf16le');
      run('schtasks', ['/Create', '/TN', id, '/SC', 'ONLOGON', '/TR', `wscript.exe "${vbs}"`, '/F']);
    } else {
      run('schtasks', ['/Delete', '/TN', id, '/F']);
      remove(bat);
      remove(vbs);
    }
  } else if (process.platform === 'darwin') {
    const label = `com.stocktools.${id}`;
    const f = path.join(home, 'Library/LaunchAgents', `${label}.plist`);
    if (cmd === 'install') {
      put(f, launchdPlist({ label, dir, node, entry }));
      run('launchctl', ['load', '-w', f]);
    } else {
      run('launchctl', ['unload', '-w', f]);
      remove(f);
    }
  } else {
    const f = path.join(home, '.config/systemd/user', `${id}.service`);
    if (cmd === 'install') {
      put(f, systemdUnit({ title, dir, node, entry }));
      run('systemctl', ['--user', 'daemon-reload']);
      run('systemctl', ['--user', 'enable', '--now', id]);
      console.log('提示：想在「沒登入桌面」時也運行，請執行 loginctl enable-linger $USER');
    } else {
      run('systemctl', ['--user', 'disable', '--now', id]);
      remove(f);
      run('systemctl', ['--user', 'daemon-reload']);
    }
  }
  if (failed && cmd === 'install') throw new Error('開機自動啟動設定失敗，請看上面的訊息');
  console.log(cmd === 'install' ? '\n✅ 已設定開機自動啟動。' : '\n✅ 已移除開機自動啟動。');
}
