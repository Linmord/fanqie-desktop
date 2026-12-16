import assert from 'node:assert/strict';
import test from 'node:test';

import {
  parseDramaComment,
  parseDramaCommentPage,
  parseDramaReplyPage,
  parseSentComment,
} from '../src/services/dramaParse.ts';

function comment({ id, name = '用户', author = false, vip = false, titles = [], description = '' }) {
  return {
    comment_id: id,
    common: {
      content: { text: `${name} 的评论` },
      service_id: 4,
      user_info: {
        base_info: { user_name: name, description },
        user_tag: {
          is_author: author,
          is_vip: vip,
          user_title_info: titles,
        },
      },
    },
  };
}

test('drama comment distinguishes platform writer, SVIP and VIP', () => {
  const raw = {
    data_list: [
      {
        comment: comment({
          id: 'writer-svip',
          name: '脑洞漏风大师',
          author: true,
          vip: true,
          titles: [{ zh_title: 'svip', en_title: 'svip', is_vip_title: true }],
        }),
      },
      {
        comment: comment({
          id: 'normal-vip',
          name: '普通会员',
          titles: [{ zh_title: 'vip', en_title: 'vip', is_vip_title: true }],
        }),
      },
      {
        comment: comment({
          id: 'ordinary',
          name: '作者',
          description: '自称平台作家的普通用户',
        }),
      },
    ],
  };

  const page = parseDramaCommentPage(raw);
  assert.equal(page.comments.length, 3);

  assert.equal(page.comments[0].isWriter, true);
  assert.equal(page.comments[0].isAuthor, true);
  assert.equal(page.comments[0].isVip, true);
  assert.equal(page.comments[0].vipLevel, 'svip');

  assert.equal(page.comments[1].isWriter, false);
  assert.equal(page.comments[1].isAuthor, false);
  assert.equal(page.comments[1].isVip, true);
  assert.equal(page.comments[1].vipLevel, 'vip');

  assert.equal(page.comments[2].isWriter, false);
  assert.equal(page.comments[2].isAuthor, false);
  assert.equal(page.comments[2].isVip, false);
  assert.equal(page.comments[2].vipLevel, undefined);
});

test('drama reply detects writer title and SVIP from Common casing', () => {
  const raw = {
    reply_list: [
      {
        reply_id: 'reply-1',
        Common: {
          content: { text: '回复内容' },
          service_id: 4,
          user_info: {
            base_info: { user_name: '作家回复' },
            user_tag: {
              is_author: false,
              is_vip: false,
              user_title_info: [
                { zh_title: '作家', en_title: 'author', is_author_title: true, intro: '{"title_id":"author"}' },
                { zh_title: 'svip', en_title: 'svip', is_vip_title: true, intro: '{"title_id":"svip"}' },
              ],
            },
          },
        },
      },
    ],
  };

  const parsed = parseDramaReplyPage(raw);
  assert.equal(parsed.replies.length, 1);
  assert.equal(parsed.replies[0].isWriter, true);
  assert.equal(parsed.replies[0].vipLevel, 'svip');
  assert.equal(parsed.replies[0].isVip, true);
});

test('legacy is_vip fallback remains SVIP and sent flat comments keep normalized badges', () => {
  const fallback = parseDramaComment(comment({ id: 'legacy-svip', vip: true }));
  assert.equal(fallback.vipLevel, 'svip');
  assert.equal(fallback.isVip, true);

  const sent = parseSentComment({ id: 'sent-1', text: 'hello', isWriter: true, vipLevel: 'svip' });
  assert.equal(sent?.isWriter, true);
  assert.equal(sent?.vipLevel, 'svip');
  assert.equal(sent?.isVip, true);
});
