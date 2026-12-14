// 造各式各样的小书（自己编的句子），返回 [{ name, text }]
const S = [
  '码头上的灯一盏接一盏亮起来，老周把渔网叠好，放在船头。',
  '她没有回头，只是把伞往肩上一搭，沿着石板路往坡上走。',
  '雨下了整整一夜，屋檐下的水缸满了又溢，院子里全是泥。',
  '“你再说一遍？”陈默把茶杯放下，声音压得很低。',
  '药铺的柜台后面摆着一排抽屉，每个抽屉上都贴着褪色的红纸。',
  '他数了三遍，钱还是少了二十块，只好又翻了一遍口袋。',
  '窗外有人在吵架，吵着吵着又笑了起来，街坊们都探出头看。',
  '小满把信折成四折，塞进外套里层，扣子一颗一颗扣好。',
  '远处传来汽笛声，雾太大，看不清是哪条船进了港。',
  '“明天一早就走，别等我。”阿青说完，转身关上了门。',
  '炉子上的汤咕嘟咕嘟地滚着，一股当归和红枣的味道飘满了厨房。',
  '账本上的字歪歪扭扭，最后一页被人撕掉了半张。',
];
let seed = 7;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
export function para(n = 400) {
  let out = []; let len = 0; let line = '';
  while (len < n) {
    const s = S[Math.floor(rnd() * S.length)];
    line += s; len += s.length;
    if (line.length > 60 || rnd() < 0.3) { out.push(line); line = ''; }
  }
  if (line) out.push(line);
  return out.join('\n');
}
const cn = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九', '二十'];
const nm = ['雾起', '夜渡', '旧账', '来客', '风向', '盐田', '灯塔', '回潮', '空船', '晚汤', '断桥', '码头', '远信', '药香', '秋汛', '老街', '归人', '潮声', '火光', '天明'];
const book = (n, head, size = 500) => Array.from({ length: n }, (_, i) => head(i + 1) + '\n' + para(size)).join('\n\n');

export function books() {
  const B = [];
  B.push({ name: '01_章回带空格', text: book(8, (i) => `第${cn[i]}回 ${nm[i]}风波`) });
  B.push({ name: '02_章回不带空格', text: book(8, (i) => `第${cn[i]}回${nm[i]}夜话`) });
  B.push({ name: '03_卷章两层', text: [1, 2].map((v) => `第${cn[v]}卷 ${nm[v + 5]}\n\n` + book(4, (i) => `第${cn[(v - 1) * 4 + i]}章 ${nm[(v - 1) * 4 + i]}`)).join('\n\n') });
  B.push({ name: '04_纯数字001', text: book(8, (i) => String(i).padStart(3, '0')) });
  B.push({ name: '05_数字顿号', text: book(8, (i) => `${i}、${nm[i]}`) });
  B.push({ name: '06_中文顿号', text: book(8, (i) => `${cn[i]}、${nm[i]}`) });
  B.push({ name: '07_英文Chapter', text: book(8, (i) => `Chapter ${i} ${nm[i]}`) });
  B.push({ name: '08_书名号括号', text: book(8, (i) => `第${cn[i]}章 《${nm[i]}》（上）`) });
  B.push({ name: '09_很长标题', text: book(6, (i) => `第${cn[i]}章 ${nm[i]}之后他终于明白那条船为什么一直停在港外不肯靠岸的缘故其实很简单就是没人来接`) });
  const traps = ['第一回合，他出拳很快，对方躲开了。', '第一回合他就输了', '第三节课刚下，走廊里全是人。', '第三节课', '第二幕后台乱成一团。', '第二幕后', '第一章写得不好，他撕了重写。', '第一章写得不好', '第十话说到一半，他停了。', '第十话说到一半', '第五章节奏太慢', '第二回想起来还是心疼', '第一节奏完全乱了', '第一幕布拉开的时候', '第九章程序走完了'];
  B.push({ name: '10_正文陷阱', text: book(6, (i) => `第${cn[i]}章 ${nm[i]}`).replace(/\n\n/g, () => '\n' + traps[Math.floor(rnd() * traps.length)] + '\n\n') + '\n' + traps.join('\n') + '\n' + para(300) });
  const toc = (n) => '目录\n' + Array.from({ length: n }, (_, i) => `第${i + 1}章 ${nm[i % 20]}${i + 1}`).join('\n') + '\n\n';
  B.push({ name: '11_目录3行', text: toc(3) + book(6, (i) => `第${i}章 ${nm[(i - 1) % 20]}${i}`) });
  B.push({ name: '12_目录30行', text: toc(30) + book(30, (i) => `第${i}章 ${nm[(i - 1) % 20]}${i}`, 200) });
  B.push({ name: '13_目录300行', text: toc(300) + book(300, (i) => `第${i}章 ${nm[(i - 1) % 20]}${i}`, 120) });
  B.push({ name: '14_中间菜单名单诗', text: book(6, (i) => `第${cn[i]}章 ${nm[i]}`).replace('\n\n第四章', '\n菜单\n第一道 清汤鸡\n第二道 当归鸭\n第三道 红枣粥\n第四道 姜母茶\n第五道 桂花糕\n第六道 杏仁露\n名单\n一号 老周\n二号 阿青\n三号 小满\n四号 陈默\n五号 阿婆\n雾里有灯\n灯下有人\n人在等船\n船在雾里\n\n第四章') });
  B.push({ name: '15_中间课表', text: book(6, (i) => `第${cn[i]}章 ${nm[i]}`).replace('\n\n第四章', '\n课表贴在墙上：\n第一节 语文\n第二节 数学\n第三节 英语\n第四节 体育\n第五节 美术\n第六节 自习\n他看了一眼就走了。\n\n第四章') });
  B.push({ name: '16_结尾后记作者的话请假条', text: book(5, (i) => `第${cn[i]}章 ${nm[i]}`) + '\n\n后记\n' + para(300) + '\n\n作者的话\n谢谢大家一路陪着，明天开新书。\n\n请假条\n家里有事，今天停更一天。' });
  B.push({ name: '17_没有章标题', text: para(9000) });
  B.push({ name: '18_只有一章', text: '第一章 雾起\n' + para(5000) });
  B.push({ name: '19_有0字的章', text: book(3, (i) => `第${cn[i]}章 ${nm[i]}`) + '\n\n第四章 空着\n\n第五章 ' + nm[5] + '\n' + para(500) });
  B.push({ name: '20_楔子序尾声', text: '楔子\n' + para(300) + '\n\n' + book(4, (i) => `第${cn[i]}章 ${nm[i]}`) + '\n\n尾声\n' + para(300) });
  B.push({ name: '21_正文里序尾声开头', text: book(4, (i) => `第${cn[i]}章 ${nm[i]}`).replace(/\n\n/g, '\n尾声渐渐散去，船也靠了岸。\n序幕拉开了\n序曲响起\n后来他才知道\n前言不搭后语\n番外地来的客人\n终章写完了吗\n引子弹出来\n\n') });
  B.push({ name: '22_正文里第X部集篇', text: book(5, (i) => `第${cn[i]}章 ${nm[i]}`).replace(/\n\n/g, '\n第一部手机是他爸送的，用了七年。\n第二集播完那晚她哭了\n第三篇稿子又被退了回来。\n\n') });
  B.push({ name: '23_全是对话', text: book(5, (i) => `第${cn[i]}章 ${nm[i]}`, 600).replace(/[^\n]+/g, (l) => l.startsWith('第') ? l : `“${l}”`) });
  B.push({ name: '24_中间数字行', text: book(5, (i) => `第${cn[i]}章 ${nm[i]}`).replace(/\n\n第三章/, '\n1、带上伞\n2、买药\n3、寄信\n2024\n100\n\n第三章') });
  B.push({ name: '25_中间第X章引用', text: book(6, (i) => `第${cn[i]}章 ${nm[i]}`).replace(/\n\n第四章/, '\n第一章 写的是雾\n第二章 写的是船\n第三章 写的是人\n第四章 写的是灯\n第五章 写的是汤\n他把提纲合上。\n\n第四章') });
  B.push({ name: '26_诗中段落短行连着章', text: book(4, (i) => `第${cn[i]}章 ${nm[i]}`).replace(/\n\n第三章/, '\n第一回 雾\n第二回 灯\n第三回 人\n第四回 船\n第五回 汤\n第六回 信\n这六首小诗是他写在船票背面的。\n\n第三章') });
  B.push({ name: '27_番外和外传', text: book(4, (i) => `第${cn[i]}章 ${nm[i]}`) + '\n\n番外一 阿青的冬天\n' + para(400) + '\n\n外传 老周\n' + para(400) });
  B.push({ name: '28_Chapter混写', text: book(6, (i) => `CHAPTER ${i}`) });
  B.push({ name: '29_开头书名作者简介', text: '雾港旧事\n作者：无名\n简介：一个港口小城里，几个人的十年。\n\n' + book(5, (i) => `第${cn[i]}章 ${nm[i]}`) });
  return B;
}
