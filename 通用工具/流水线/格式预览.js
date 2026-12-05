/* ============================================================
   流水线 · 格式预览（window.FormatPeek，2026-12-05 他要的）
   「提示词」那一步顶上点「格式预览」，弹出视频提示词格式图：同文件夹的 视频提示词格式.html，
   和旁边的 视频提示词格式.pdf 是同一张（PDF 照它打印）。两样都跟安装包走，装好、升级时工具同步存进工作文件夹的 通用工具\流水线。
   格式再改，AI 写稿规矩（shot-styles.js、jobs.js）、写稿页灰字和这张图一起改，改完照 .html 重新打印 PDF。
   要先引 公用/界面.js（h、dialog、dlgShell）。测试：测试/格式预览_测试.cjs
   ============================================================ */
(function () {
'use strict';
const PAGE = '视频提示词格式.html', PDF = '视频提示词格式.pdf';
function open() {
  return dialog(close => {
    const shell = dlgShell('视频提示词格式', ['PDF 版跟着软件存在工作文件夹的 ', h('b', null, '通用工具\\流水线\\' + PDF), '，可以打印。'],
      h('iframe', { class: 'fmt-peek', src: PAGE, title: '视频提示词格式' }),
      [h('button', { class: 'btn ink', 'data-focus': '', onclick: () => close(true) }, '关闭')]);
    shell.classList.add('wide', 'pin', 'fmt');
    return shell;
  });
}
const btn = () => h('button', { class: 'btn sm', title: '看视频提示词该怎么写：从上到下六块，事件脚本一镜五栏', onclick: () => { open(); } }, '格式预览');
window.FormatPeek = Object.freeze({ PAGE, PDF, open, btn });
})();
