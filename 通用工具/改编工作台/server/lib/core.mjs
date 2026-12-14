// 公用/核心.js（流水线各页、项目管理、剧本读写.js 共用的那一份）在后台这边的入口。
// 12-14（开发规范第 1 条）：读写 zip、读 Word、流水线剧本的写法和认法都用它，小说改编不再自己另写一份。
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
export const Core = require('../../../公用/核心.js');
