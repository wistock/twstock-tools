// 開機自動啟動：三種服務管理器都要帶 STOCKTOOLS_SUPERVISED=1，設定頁「重新啟動」（exit 42）才會被重開而不是直接停掉。
import test from 'node:test';
import assert from 'node:assert/strict';
import { SUPERVISED_ENV, launchdPlist, systemdUnit, windowsCmd } from '../src/autostart.mjs';

const app = { title: '台股晴雨表', dir: '/home/u/台股 工具', node: '/usr/bin/node', entry: 'server.mjs', label: 'com.stocktools.market-barometer' };

test('變數名稱就是伺服器判斷有沒有被監督的那一個', () => {
  assert.equal(SUPERVISED_ENV, 'STOCKTOOLS_SUPERVISED');
});

test('systemd unit：Environment=STOCKTOOLS_SUPERVISED=1，非 0 結束會重啟', () => {
  const unit = systemdUnit(app);
  assert.match(unit, /^\[Service\][\s\S]*^Environment=STOCKTOOLS_SUPERVISED=1$/m);
  assert.match(unit, /^Restart=on-failure$/m);
  assert.match(unit, /^ExecStart=\/usr\/bin\/node server\.mjs$/m);
});

test('macOS plist：EnvironmentVariables 帶 STOCKTOOLS_SUPERVISED=1，路徑做 XML 跳脫', () => {
  const plist = launchdPlist({ ...app, dir: '/Users/u/A&B <x>' });
  assert.match(plist, /<key>EnvironmentVariables<\/key><dict><key>STOCKTOOLS_SUPERVISED<\/key><string>1<\/string><\/dict>/);
  assert.match(plist, /<key>SuccessfulExit<\/key><false\/>/);
  assert.match(plist, /<string>\/Users\/u\/A&amp;B &lt;x&gt;<\/string>/);
});

test('Windows cmd：set STOCKTOOLS_SUPERVISED=1，exit 42 重跑', () => {
  const cmd = windowsCmd(app);
  assert.match(cmd, /\r\nset STOCKTOOLS_SUPERVISED=1\r\n:run\r\n/);
  assert.match(cmd, /if %errorlevel%==42 goto run/);
});
