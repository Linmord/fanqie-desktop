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

test('drama comment keeps image_data_list stickers and image-only comments', () => {
  const sticker = comment({ id: 'sticker-1', name: '奶龙天堂神圣' });
  sticker.common.content_type = 2;
  sticker.common.content = {
    text: '哎，这些神明看着好搞笑啊。',
    image_data_list: {
      image_data: [{
        dynamic_url: 'http://p3-reading-sign.fqnovelpic.com/ies.fe.effect/a~tplv-s85hriknmn-jpeg-v1:300:0.awebp?x=1',
        web_url: 'https://p3-reading-sign.fqnovelpic.com/ies.fe.effect/a~tplv-s85hriknmn-jpeg-v1:300:0.awebp?x=1',
        width: 240,
        height: 240,
        image_type: 2,
        thumb_nails: [{ dynamic_url: 'https://p3-reading-sign.fqnovelpic.com/thumb.webp', width: 120, height: 120 }],
      }],
    },
  };
  const imageOnly = comment({ id: 'image-1' });
  imageOnly.common.content_type = 2;
  imageOnly.common.content = {
    text: '',
    image_data_list: {
      image_data: [{
        web_url: 'https://p3-reading-sign.fqnovelpic.com/photo.jpeg?x=1',
        format: 'jpeg',
        width: 262,
        height: 262,
      }],
    },
  };
  const page = parseDramaCommentPage({ data_list: [{ comment: sticker }, { comment: imageOnly }] });
  assert.equal(page.comments.length, 2);
  assert.equal(page.comments[0].images.length, 1);
  assert.equal(page.comments[0].images[0].sticker, true);
  assert.equal(
    page.comments[0].images[0].url,
    'https://p3-reading-sign.fqnovelpic.com/ies.fe.effect/a~tplv-s85hriknmn-jpeg-v1:300:0.awebp?x=1',
  );
  assert.equal(page.comments[0].images[0].thumb, 'https://p3-reading-sign.fqnovelpic.com/thumb.webp');
  assert.equal(page.comments[0].images[0].width, 240);
  assert.equal(page.comments[1].text, '');
  assert.equal(page.comments[1].images.length, 1);
  assert.equal(page.comments[1].images[0].sticker, undefined);
});

test('drama comment page marks empty object as transient but keeps real empty list', () => {
  const glitch = parseDramaCommentPage({});
  assert.equal(glitch.comments.length, 0);
  assert.equal(glitch.transientEmpty, true);

  const realEmpty = parseDramaCommentPage({
    common_list_info: { cursor: '', has_more: false, total: 0 },
    data_list: [],
  });
  assert.equal(realEmpty.comments.length, 0);
  assert.equal(realEmpty.transientEmpty, false);
  assert.equal(realEmpty.hasMore, false);

  const emptyWithMore = parseDramaCommentPage({
    common_list_info: { cursor: 'next', has_more: true, total: 30 },
    data_list: [],
  });
  assert.equal(emptyWithMore.hasMore, true);
});
