import assert from 'node:assert/strict';
import test from 'node:test';

import {
  isIdentityOrLevelTitle,
  novelCommentBadges,
} from '../src/components/CommentDrawer/commentBadges.ts';

const BOOK = {
  bookId: '7346057588347259929',
  bookAuthor: '不要大脑要小脑',
};

test('《序列：吃神者》顶层真作者有且仅有一个作者标，SVIP 仍保留', () => {
  const badges = novelCommentBadges({
    isBookAuthor: true,
    isAuthor: true,
    isPlatformWriter: false,
    bookId: BOOK.bookId,
    creatorId: '2140100841977241',
    userId: '2140100841977241',
    userName: '不要大脑要小脑',
    isVip: true,
    titles: ['svip', '作者'],
  }, BOOK);
  assert.deepEqual(badges, { author: true, vip: 'svip', title: null });
});

test('平台作家回复/顶层不误标成本书作者', () => {
  const reply = novelCommentBadges({
    isAuthor: true,
    isPlatformWriter: true,
    bookId: BOOK.bookId,
    userId: '109071526330',
    userName: '可爱之神 末影界小末',
    titles: ['作家'],
  }, BOOK);
  assert.equal(reply.author, false);
  assert.equal(reply.title, null);

  for (const name of ['重开的rose', '青梧待读', '怪癖先生', '庚焖', '槻泷泉', '橘雪莉酱']) {
    for (const title of ['作家', '作者', '作家Lv.1', '作者Lv.2']) {
      const badges = novelCommentBadges({
        isBookAuthor: false,
        isAuthor: true,
        isPlatformWriter: true,
        bookId: BOOK.bookId,
        userId: '10001',
        userName: name,
        titles: [title],
      }, BOOK);
      assert.equal(badges.author, false, `${name}/${title}`);
      assert.equal(badges.title, null);
    }
  }
});

test('旧服务缺结构化字段时仅对精确书名作者+无作家称号兜底，宁缺毋滥', () => {
  const oldAuthor = novelCommentBadges({
    isAuthor: true,
    bookId: BOOK.bookId,
    userName: '不要大脑要小脑',
    titles: ['svip'],
  }, BOOK);
  assert.equal(oldAuthor.author, true);

  const otherWriter = novelCommentBadges({
    isAuthor: true,
    bookId: BOOK.bookId,
    userName: '不要大脑要小脑',
    titles: ['作家'],
  }, BOOK);
  assert.equal(otherWriter.author, false);

  const wrongName = novelCommentBadges({
    isAuthor: true,
    bookId: BOOK.bookId,
    userName: '不要大脑要小脑的读者',
    titles: ['svip'],
  }, BOOK);
  assert.equal(wrongName.author, false);

  const wrongBook = novelCommentBadges({
    isAuthor: true,
    bookId: '7659970228410960958',
    userName: '不要大脑要小脑',
    titles: ['svip'],
  }, BOOK);
  assert.equal(wrongBook.author, false);

  assert.equal(novelCommentBadges({
    isAuthor: true,
    userName: '不要大脑要小脑',
    titles: ['svip'],
  }, {}).author, false);
});

test('普通用户作者自述/平台称号不会产生作者标', () => {
  for (const title of ['作者', '作家', ' 作 者 ', '作家Ｌｖ．１']) {
    const badges = novelCommentBadges({
      isAuthor: false,
      isVip: false,
      titles: [title],
    });
    assert.equal(badges.author, false);
    assert.equal(badges.title, null);
  }
  assert.equal(novelCommentBadges({
    isAuthor: false,
    userName: '普通读者',
    titles: ['2号地球'],
  }, BOOK).author, false);
});

test('作家Lv.N 被过滤，真实装饰称号继续显示', () => {
  assert.equal(isIdentityOrLevelTitle('作家Lv.1'), true);
  assert.equal(isIdentityOrLevelTitle('作者ＬＶ．２'), true);
  assert.equal(isIdentityOrLevelTitle('2号地球'), false);
  assert.deepEqual(
    novelCommentBadges({
      isBookAuthor: true,
      isAuthor: true,
      titles: ['作者', '作家Lv.1', '２号地球', '祈愿星'],
    }, BOOK),
    { author: true, vip: null, title: '２号地球' },
  );
});

test('VIP、SVIP 合并为单一规范等级，raw vip 也能显示一次', () => {
  assert.deepEqual(
    novelCommentBadges({ isAuthor: false, isVip: true, titles: ['SVIP'] }),
    { author: false, vip: 'svip', title: null },
  );
  assert.deepEqual(
    novelCommentBadges({ isAuthor: false, isVip: false, titles: ['ｖ ｉ ｐ'] }),
    { author: false, vip: 'vip', title: null },
  );
  assert.deepEqual(
    novelCommentBadges({ isAuthor: false, isVip: true, vipLevel: 'vip', titles: ['svip', '2号地球'] }),
    { author: false, vip: 'svip', title: '2号地球' },
  );
});
