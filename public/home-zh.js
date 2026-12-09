/* Chinese text for the course-first home page (added on top of i18n.js) */
(function () {
  var D = window.ME_DICT; if (!D) return;
  var add = {
    'Media Engine - Learn English Grammar': 'Media Engine - 学习英语语法',
    'Learn English Grammar, Taught in Chinese': '用中文学习英语语法',
    'Start with a free chapter. Learn with an animated teacher, audio, practice questions and tests.': '从免费章节开始。动画老师讲解,配有音频、练习题和测试。',
    'Start the free chapter': '开始免费章节',
    'Create a free account': '创建免费账号',
    'It takes one minute. No email code is needed.': '只需一分钟,无需邮箱验证码。',
    'Choose your course': '选择课程',
    'Open the course and start with the free first chapter.': '打开课程,从免费的第一章开始。',
    'Learn chapter by chapter': '逐章学习',
    'Watch the teacher, practise, pass the test and move on.': '观看老师讲解,做练习,通过测试,再继续下一章。',
    'Our Course': '我们的课程',
    'English Grammar Foundations': '英语语法基础',
    'English grammar taught in Chinese for complete beginners.': '专为零基础学习者设计的中文英语语法课程。',
    '31 chapters in 6 modules': '共 6 个模块、31 章',
    '· The first chapter is free': '· 第一章免费',
    'Create free account': '创建免费账号',
    'Ready to start learning?': '准备好开始学习了吗?',
    'Also from Media Engine:': '媒体引擎还提供:',
    'Media tools': '媒体工具',
    'for business cards, ID cards, certificates and posters.': '可制作名片、工作证、证书和海报。'
  };
  for (var k in add) if (!D[k]) D[k] = add[k];
  if (window.ME_REAPPLY) try { window.ME_REAPPLY(); } catch (e) {}
})();
