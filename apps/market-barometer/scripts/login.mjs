import { login } from '@stocktools/kit';
try {
  await login({ appName: 'Market Barometer' });
  console.log('✅ Wistock 登入成功');
} catch (e) {
  console.error(`✗ ${e.message}`);
  process.exit(1);
}
