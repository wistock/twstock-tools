// 本機資料放哪裡：預設 app 底下的 data/；設 STOCKTOOLS_DATA_DIR 可改到別處（測試、冒煙測試用暫存資料夾，不動到真的資料）。
// 範例檔（today.sample.json 等）隨程式發佈，永遠從 app 的 data/ 讀。
import path from 'node:path';

export const APP_DIR = path.join(import.meta.dirname, '..');
export const DATA_DIR = path.resolve(APP_DIR, process.env.STOCKTOOLS_DATA_DIR || 'data');
export const dataFile = (name) => path.join(DATA_DIR, name);
export const sampleFile = (name) => path.join(APP_DIR, 'data', name);
