// 專案層級的版控檢查要知道「哪些檔案在版控裡」。從下載的壓縮檔執行時沒有 git 歷史：這類檢查略過；
// CI 上一定是 git 工作樹，拿不到就大聲失敗，不讓檢查默默變成略過。
import { execFileSync } from 'node:child_process';

export const NO_GIT = '不是 git 工作樹（例如下載的壓縮檔），略過版控檢查';

/** `git ls-files <args>` 的結果；不是 git 工作樹或沒裝 git 時回 null（CI 上改為丟錯）。 */
export function gitFiles(root, args = []) {
  try {
    return execFileSync('git', ['ls-files', '-z', ...args], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
      .split('\0') // -z：中文檔名才不會被加引號跳脫、讓副檔名比對落空
      .filter(Boolean);
  } catch (e) {
    if (process.env.CI) throw new Error(`CI 上必須是 git 工作樹才能做版控檢查：${e.message}`);
    return null;
  }
}
