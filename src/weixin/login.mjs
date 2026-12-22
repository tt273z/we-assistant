import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { existsSync, writeFileSync } from 'node:fs';
import { login } from '../transport.mjs';

const destination = process.argv[2];
if (!destination?.endsWith('.local.json') || existsSync(destination) || !process.stdout.isTTY || !process.stdin.isTTY) {
  throw new Error('Run interactively with a new *.local.json path outside the repository');
}
const terminal = createInterface({ input: process.stdin, output: process.stdout });
try {
  const account = await login(value => {
    if (typeof value !== 'string' || /[\x00-\x1f\x7f]/.test(value)) throw new Error('Invalid QR data');
    const result = spawnSync('qrencode', ['-t', 'ANSIUTF8'], { input: value, stdio: ['pipe', 'inherit', 'ignore'] });
    if (result.status !== 0) console.log('请用本地离线工具将以下内容转为二维码，切勿上传或转发：\n%s', value);
  }, signal => terminal.question('请输入微信验证码：', { signal }));
  writeFileSync(destination, JSON.stringify(account), { mode: 0o600, flag: 'wx' });
  console.log('已保存绑定。请确认账号归属后再启动。');
} catch {
  console.error('绑定未完成。请检查网络、二维码、账号授权和目标文件。');
  process.exitCode = 1;
} finally {
  terminal.close();
}
