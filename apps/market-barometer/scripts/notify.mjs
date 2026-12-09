// node scripts/notify.mjs "訊息"（環境變數見 @stocktools/kit 的 notify）
import { notify } from '@stocktools/kit';
await notify(process.argv[2]);
