// Skill 頁的內容：指令與版本取自 README.md，工具與全文取自 SKILL.md，說明在 skill.json。
// 任何一邊改變而另一邊沒有更新時會直接失敗，不會產生過期的說明。
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = new URL('../../', import.meta.url);
const text = (path) => readFileSync(new URL(path, ROOT), 'utf8');
/** 說明中唯一可以出現的服務網址；掃描內部網址時只排除這一段內容。 */
export const SKILL_URL = 'http://127.0.0.1:8080/mcp';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const squeeze = (line) => line.replace(/\s+#[^#]*$/, '').replace(/\s+/g, ' ').trim();

/** README 中一個 agent 的指令；行尾的註解由 skill.json 的說明取代。 */
export function commandsOf(readme, name) {
  const start = readme.indexOf(`\n### ${name}\n`);
  const section = start < 0 ? '' : readme.slice(start + 1).split(/\n#{2,3} /)[0];
  const block = /```bash\n([\s\S]*?)```/.exec(section)?.[1];
  if (!block) throw new Error(`README 沒有 ${name} 的指令`);
  return { section, commands: block.trim().split('\n').map((line) => line.replace(/\s+# .*$/, '').trim()) };
}

export function buildSkill({ readme = text('README.md'), skill = text('skills/infoweaver/SKILL.md'), page = JSON.parse(text('tools/demo/skill.json')) } = {}) {
  const problems = [];
  const expect = (ok, message) => { if (!ok) problems.push(message); };
  const tools = [...skill.matchAll(/^\d+\. `(\w+)`/gm)].map(([, name]) => name);
  // SKILL.md 的步驟寫成 1、2、3、4、6，第 5 步不使用工具。
  expect(same(tools, Object.keys(page.tools)), `SKILL.md 的工具是 ${tools.join('、')}，和 skill.json 不同`);

  const usage = readme.split('\n## ').find((part) => part.startsWith('Use it from your own agent')) ?? '';
  expect(/the platform must be running/.test(usage), 'README 沒有說明平台必須在執行中');
  const connect = [...skill.matchAll(/^\w+ mcp add .*$/gm)].map(([line]) => squeeze(line));
  const agents = page.agents.map(({ readme: heading, name, commands: labels, row, status, note, quotes }) => {
    const { commands } = commandsOf(readme, heading);
    expect(commands.length === labels.length, `${name}：README 有 ${commands.length} 個指令，skill.json 有 ${labels.length} 個說明`);
    expect(commands.some((command) => connect.includes(squeeze(command))), `${name}：README 的連線指令和 SKILL.md 不同`);
    const cells = new RegExp(`^\\| ${heading} ([\\d.]+) \\| (.*?) \\| (.*?) \\|$`, 'm').exec(readme);
    expect(cells && same([cells[2], cells[3]], row), `${name}：README 的實測狀態已經改變：${cells?.[0] ?? '找不到'}`);
    for (const quote of quotes) expect(usage.includes(quote), `${name}：README 沒有「${quote}」，請更新說明`);
    return { name, version: cells?.[1], status, note, commands: commands.map((command, i) => ({ label: labels[i], command })) };
  });
  const { intro, parts, setup } = page;
  const result = { intro, parts, setup, tools: tools.map((name) => ({ name, text: page.tools[name] })), agents, source: skill };
  const urls = [...JSON.stringify(result).matchAll(/https?:\/\/[^\s"'`\\)]+/g)].map(([url]) => url);
  expect(urls.length > 0 && urls.every((url) => url === SKILL_URL), `說明中有其他網址：${urls.filter((url) => url !== SKILL_URL).join('、')}`);
  if (problems.length) throw new Error(`Skill 頁和文件不一致：\n${problems.join('\n')}`);
  return result;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const { agents, tools } = buildSkill();
    for (const { name, version, status, commands } of agents) {
      console.log(`ok   ${name} ${version}：${commands.length} 個指令和 README 相同，連線指令和 SKILL.md 相同；狀態：${status.map(([, label]) => label).join('；')}`);
    }
    console.log(`ok   ${tools.length} 個工具和 SKILL.md 相同：${tools.map((t) => t.name).join('、')}`);
  } catch (error) {
    console.error(`FAIL ${error.message}`);
    process.exitCode = 1;
  }
}
