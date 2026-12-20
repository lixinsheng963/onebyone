const config = require('./config');
const mock = require('./mock');
const { initial } = require('./format');

function token() {
  return wx.getStorageSync('campus_token') || '';
}

function assetUrl(url) {
  const raw = String(url || '');
  if (!raw) return '';
  if (/^https?:\/\//i.test(raw)) return raw;
  if (raw.indexOf('/uploads/') === 0) {
    return `${config.baseUrl.replace(/\/api\/v1\/?$/, '')}${raw}`;
  }
  return raw;
}

function showSchoolRequired() {
  wx.showModal({
    title: '请选择学校',
    content: '请先到“我的”页面选择学校，再使用发布、评论、点赞等功能。',
    showCancel: false,
    confirmText: '去选择',
    success() {
      wx.switchTab({ url: '/pages/me/index' });
    }
  });
}

function request(path, method, data) {
  const currentUser = wx.getStorageSync('campus_user');
  const write = (method || 'GET') !== 'GET';
  const authPath = path.indexOf('/auth/') === 0;
  const browsingWrite = /\/posts\/[^/]+\/view$/.test(path);
  if (write && !browsingWrite && currentUser && !authPath && path !== '/me' && (!currentUser.admittedAt || !currentUser.school)) {
    if (!currentUser.admittedAt) {
      wx.reLaunch({ url: '/pages/auth/index' });
    } else {
      showSchoolRequired();
    }
    return Promise.reject(new Error('请先完成学校选择'));
  }
  return new Promise((resolve, reject) => {
    wx.request({
      url: `${config.baseUrl}${path}`,
      method: method || 'GET',
      data: data || {},
      header: {
        'content-type': 'application/json',
        'x-user-token': token()
      },
      success(res) {
        if (res.statusCode >= 200 && res.statusCode < 300 && res.data && res.data.code === 'OK') {
          resolve(res.data.data);
        } else {
          const error = new Error((res.data && res.data.message) || '请求失败');
          error.statusCode = res.statusCode;
          error.body = res.data;
          if (res.statusCode === 403 && /禁言/.test(error.message) && token()) {
            wx.request({
              url: `${config.baseUrl}/me`,
              header: { 'x-user-token': token() },
              success(meRes) {
                const me = meRes.data && meRes.data.data;
                if (me && me.mutedUntil) {
                  const minutes = Math.max(1, Math.ceil((new Date(me.mutedUntil).getTime() - Date.now()) / 60000));
                  error.message = `账号已被禁言：${me.statusReason || '违反社区公约'}，预计 ${minutes} 分钟后恢复`;
                }
                reject(error);
              },
              fail() { reject(error); }
            });
            return;
          }
          reject(error);
        }
      },
      fail: reject
    });
  });
}

function login() {
  if (!config.useRemote) {
    const user = mock.login();
    wx.setStorageSync('campus_token', 'mock_token');
    return Promise.resolve(user);
  }
  return new Promise((resolve, reject) => {
    wx.login({
      success(res) {
        request('/auth/wechat/login', 'POST', { code: res.code || 'demo-code' })
          .then((data) => {
            wx.setStorageSync('campus_token', data.token);
            wx.setStorageSync('campus_user', data.user);
            const app = getApp();
            if (app) app.setUser(data.user);
            resolve(data.user);
          })
          .catch(reject);
      },
      fail() {
        request('/auth/wechat/login', 'POST', { code: 'demo-code' })
          .then((data) => {
            wx.setStorageSync('campus_token', data.token);
            wx.setStorageSync('campus_user', data.user);
            resolve(data.user);
          })
          .catch(reject);
      }
    });
  });
}

function checkInvite(code) {
  if (!config.useRemote) return Promise.resolve(mock.checkInvite(code));
  return request('/auth/invite/check', 'POST', { code });
}

function redeem(code) {
  if (!config.useRemote) return Promise.resolve(mock.redeem(code));
  return request('/auth/invite/redeem', 'POST', { code }).then((result) => {
    if (result && result.ok && result.user) {
      wx.setStorageSync('campus_user', result.user);
      const app = getApp();
      if (app) app.setUser(result.user);
    }
    return result;
  });
}

function logout() {
  if (config.useRemote) request('/auth/logout', 'POST').catch(() => {});
  (wx.getStorageInfoSync().keys || []).forEach((key) => {
    if (key.indexOf('campus_') === 0) wx.removeStorageSync(key);
  });
  const app = getApp();
  if (app) app.setUser(null);
}

function updateProfile(profile) {
  if (!config.useRemote) {
    const user = Object.assign({}, getUser() || {}, profile);
    wx.setStorageSync('campus_user', user);
    return Promise.resolve(user);
  }
  return request('/me', 'PUT', profile).then((user) => {
    wx.setStorageSync('campus_user', user);
    const app = getApp();
    if (app) app.setUser(user);
    return user;
  });
}

function getUser() {
  return wx.getStorageSync('campus_user') || null;
}

function normalizePost(post) {
  if (!post) return post;
  const author = Object.assign({}, post.author || {});
  return Object.assign({}, post, {
    id: post.id || post.publicId,
    time: post.time || post.publishedAt || post.createdAt,
    createdAt: post.createdAt || post.time || post.publishedAt,
    likeCount: post.likeCount || 0,
    favoriteCount: post.favoriteCount || 0,
    shareCount: post.shareCount || 0,
    commentCount: post.commentCount || 0,
    latitude: post.latitude,
    longitude: post.longitude,
    media: post.media || [],
    liked: Boolean(post.liked),
    favorited: Boolean(post.favorited),
    author: {
      nickname: author.nickname || '同学',
      avatar: author.avatar || '',
      initial: initial(author.isAnonymous ? author.alias : author.nickname),
      alias: author.alias,
      isAnonymous: Boolean(author.isAnonymous),
      isOfficial: Boolean(author.isOfficial),
      level: author.level
    }
  });
}

function normalizeComment(comment) {
  const author = Object.assign({}, comment.author || {});
  author.avatar = author.avatar || '';
  author.initial = initial(author.isAnonymous ? author.alias : author.nickname);
  author.isAi = Boolean(author.isAi);
  author.aiPersona = author.aiPersona || '';
  return Object.assign({}, comment, {
    author,
    time: comment.time || comment.createdAt,
    audioUrl: assetUrl(comment.audioUrl),
    audioDuration: comment.audioDurationMs ? Math.max(1, Math.round(Number(comment.audioDurationMs) / 1000)) : 0,
    replies: (comment.replies || []).map((reply) => {
      const replyAuthor = Object.assign({}, reply.author || {});
      replyAuthor.avatar = replyAuthor.avatar || '';
      replyAuthor.initial = initial(replyAuthor.isAnonymous ? replyAuthor.alias : replyAuthor.nickname);
      replyAuthor.isAi = Boolean(replyAuthor.isAi);
      replyAuthor.aiPersona = replyAuthor.aiPersona || '';
      return Object.assign({}, reply, {
        author: replyAuthor,
        time: reply.time || reply.createdAt,
        audioUrl: assetUrl(reply.audioUrl),
        audioDuration: reply.audioDurationMs ? Math.max(1, Math.round(Number(reply.audioDurationMs) / 1000)) : 0
      });
    })
  });
}

function normalizeDetail(data) {
  const comments = (data.comments || []).map(normalizeComment);
  const roots = comments.filter((item) => !item.rootId && !item.parentId);
  // API returns root comments with nested replies; only regroup when the
  // response is still a flat comment list (legacy/mock shape).
  if (comments.some((item) => item.rootId || item.parentId)) {
    roots.forEach((root) => {
      root.replies = comments.filter((item) => item.rootId === root.id || item.parentId === root.id);
    });
  }
  return { post: normalizePost(data.post), comments: roots };
}

function getFeed(tab) {
  if (!config.useRemote) return Promise.resolve(mock.getFeed(tab));
  return request(`/feed?tab=${tab || 'latest'}`).then((items) => (items || []).map(normalizePost));
}

function getPost(id) {
  if (!config.useRemote) return Promise.resolve(mock.getPost(id));
  return request(`/posts/${id}`).then(normalizeDetail);
}

function getEmergency() {
  if (!config.useRemote) return Promise.resolve(mock.getEmergency());
  return request('/notices/emergency');
}

function getNormalNotice() {
  if (!config.useRemote) return Promise.resolve(mock.getNormalNotice());
  return request('/notices').then((items) => (items || []).find((item) => item.type === 'normal') || null);
}

function getNotice(id) {
  if (!config.useRemote) return Promise.resolve(mock.getNotice(id));
  return request(`/notices/${id}`);
}

function toggleLike(id, liked) {
  if (!config.useRemote) return Promise.resolve(mock.toggleLike(id));
  return request(`/posts/${id}/like`, liked === false ? 'DELETE' : 'POST');
}

function recordShare(id) {
  if (!config.useRemote) return Promise.resolve({ count: 0 });
  return request(`/posts/${id}/share`, 'POST');
}

function toggleFavorite(id, favorited) {
  if (!config.useRemote) return Promise.resolve(mock.toggleFavorite(id));
  return request(`/posts/${id}/favorite`, favorited === false ? 'DELETE' : 'POST');
}

function addComment(postId, text, replyTo, anonymity, extra) {
  if (!config.useRemote) return Promise.resolve(mock.addComment(postId, text, replyTo, anonymity));
  const voice = extra || {};
  return request(`/posts/${postId}/comments`, 'POST', {
    text,
    anonymity,
    replyToCommentId: replyTo ? (replyTo.rootId || replyTo.id) : undefined,
    audioUrl: voice.audioUrl || undefined,
    audioDurationMs: voice.audioDurationMs || undefined
  });
}

function deletePost(id) {
  if (!config.useRemote) return Promise.resolve(mock.deletePost(id));
  return request(`/posts/${id}`, 'DELETE');
}

function pinPost(id, pinned) {
  if (!config.useRemote) return Promise.resolve(mock.pinPost(id, pinned));
  return request(`/posts/${id}/pin`, pinned === false ? 'DELETE' : 'POST');
}

function uploadMedia(filePath, options) {
  const opts = options || {};
  const query = [];
  if (opts.purpose) query.push(`purpose=${encodeURIComponent(opts.purpose)}`);
  if (opts.kind) query.push(`kind=${encodeURIComponent(opts.kind)}`);
  const suffix = query.length ? `?${query.join('&')}` : '';
  const label = opts.kind === 'video' ? '视频' : '图片';
  if (!config.useRemote) {
    return Promise.resolve({ id: `local_${Date.now()}`, url: filePath, width: 1000, height: opts.kind === 'video' ? 0 : 750, kind: opts.kind || 'image' });
  }
  const currentUser = wx.getStorageSync('campus_user');
  if (currentUser && !currentUser.school && opts.purpose !== 'avatar') {
    showSchoolRequired();
    return Promise.reject(new Error('请先选择学校'));
  }
  return new Promise((resolve, reject) => {
    wx.uploadFile({
      url: `${config.baseUrl}/media${suffix}`,
      filePath,
      name: 'file',
      timeout: opts.timeout || (opts.kind === 'video' ? 300000 : 60000),
      header: { 'x-user-token': token() },
      success(res) {
        try {
          const payload = JSON.parse(res.data || '{}');
          if (res.statusCode >= 200 && res.statusCode < 300 && payload.code === 'OK') {
            resolve(payload.data);
          } else {
            reject(new Error(payload.message || `${label}上传失败`));
          }
        } catch (error) {
          reject(new Error(`${label}上传返回异常`));
        }
      },
      fail: reject
    });
  });
}

function transcribeAudio(filePath, engine) {
  if (!config.useRemote) {
    return Promise.resolve({ text: '这是演示语音转写结果，可以继续编辑。' });
  }
  const currentUser = wx.getStorageSync('campus_user');
  if (currentUser && !currentUser.school) {
    showSchoolRequired();
    return Promise.reject(new Error('请先选择学校'));
  }
  const query = engine ? `?engine=${encodeURIComponent(engine)}` : '';
  return new Promise((resolve, reject) => {
    wx.uploadFile({
      url: `${config.baseUrl}/media/transcribe${query}`,
      filePath,
      name: 'file',
      timeout: 60000,
      header: { 'x-user-token': token() },
      success(res) {
        try {
          const payload = JSON.parse(res.data || '{}');
          if (res.statusCode >= 200 && res.statusCode < 300 && payload.code === 'OK') {
            resolve(payload.data);
          } else {
            reject(new Error(payload.message || '语音识别失败'));
          }
        } catch (error) {
          reject(new Error('语音识别返回异常'));
        }
      },
      fail() {
        reject(new Error('语音识别网络异常'));
      }
    });
  });
}

function uploadVoice(filePath, durationMs) {
  if (!config.useRemote) {
    return Promise.resolve({ url: filePath, durationMs, mime: 'audio/mpeg', size: 0 });
  }
  const currentUser = wx.getStorageSync('campus_user');
  if (currentUser && !currentUser.school) {
    showSchoolRequired();
    return Promise.reject(new Error('请先选择学校'));
  }
  return new Promise((resolve, reject) => {
    wx.uploadFile({
      url: `${config.baseUrl}/media/audio?duration=${encodeURIComponent(durationMs)}`,
      filePath,
      name: 'file',
      timeout: 120000,
      header: { 'x-user-token': token() },
      success(res) {
        try {
          const payload = JSON.parse(res.data || '{}');
          if (res.statusCode >= 200 && res.statusCode < 300 && payload.code === 'OK') {
            resolve(payload.data);
          } else {
            reject(new Error(payload.message || '语音上传失败'));
          }
        } catch (error) {
          reject(new Error('语音上传返回异常'));
        }
      },
      fail() {
        reject(new Error('语音上传网络异常'));
      }
    });
  });
}

function publish(data) {
  if (!config.useRemote) return Promise.resolve(mock.publish(data));
  return request('/posts', 'POST', {
    text: data.text,
    topic: data.topic,
    location: data.location,
    latitude: data.latitude,
    longitude: data.longitude,
    anonymity: data.anonymity,
    commentsEnabled: data.commentsEnabled,
    mediaIds: data.mediaIds || []
  }).then((result) => ({
    ok: true,
    status: (result && result.post && result.post.status) || 'pending',
    message: (result && result.message) || '已提交审核，通常 30 分钟内完成'
  }));
}

function getNotifications() {
  if (!config.useRemote) return Promise.resolve(mock.getNotifications());
  return request('/notifications').then((items) => (items || []).map((item) => Object.assign({}, item, { time: item.time || item.createdAt })));
}

function markRead(id) {
  if (!config.useRemote) {
    mock.markRead(id);
    return Promise.resolve({ read: true });
  }
  return request(`/notifications/${id}/read`, 'POST');
}

function getMyPosts() {
  if (!config.useRemote) return Promise.resolve(mock.getMyPosts());
  return request('/me/posts').then((items) => (items || []).map(normalizePost));
}

function getMyComments() {
  if (!config.useRemote) return Promise.resolve(mock.getMyComments());
  return request('/me/comments').then((items) => (items || []).map(normalizeComment));
}

function getMyCommentThreads() {
  if (!config.useRemote) return Promise.resolve(mock.getMyCommentThreads());
  return request('/me/comment-threads').then((items) => (items || []).map((thread) => Object.assign({}, thread, {
    comments: (thread.comments || []).map((comment) => Object.assign({}, comment, {
      time: comment.createdAt
    }))
  })));
}

function getFavorites() {
  if (!config.useRemote) return Promise.resolve(mock.getFavorites());
  return request('/me/favorites').then((items) => (items || []).map(normalizePost));
}

function getTopics() {
  return Promise.resolve(mock.getTopics());
}

function getViewData(postId) {
  if (!config.useRemote) return Promise.resolve({ counted: true });
  return request(`/posts/${postId}/view`, 'POST', { visibleMs: 3200 });
}

function createReport(data) {
  if (!config.useRemote) return Promise.resolve({ id: `r_${Date.now()}`, status: 'pending' });
  return request('/reports', 'POST', data);
}

function submitAppeal(data) {
  if (!config.useRemote) return Promise.resolve({ status: 'pending', message: '申诉已提交' });
  return request('/appeals', 'POST', data);
}

function getAiHistory() {
  if (!config.useRemote) return Promise.resolve({ items: [] });
  return request('/ai/history', 'GET');
}

function aiChat(message) {
  if (!config.useRemote) {
    return Promise.resolve({
      answer: '这是一条本地演示回复。',
      citations: [],
      conversationId: 'demo'
    });
  }
  return request('/ai/chat', 'POST', { message });
}

function aiPresence(online) {
  if (!config.useRemote) return Promise.resolve({ online: Boolean(online) });
  return request('/ai/presence', 'POST', { online: Boolean(online) });
}

module.exports = {
  checkInvite,
  login,
  redeem,
  logout,
  updateProfile,
  getUser,
  getFeed,
  getPost,
  getEmergency,
  getNormalNotice,
  getNotice,
  toggleLike,
  toggleFavorite,
  recordShare,
  addComment,
  uploadMedia,
  transcribeAudio,
  uploadVoice,
  deletePost,
  pinPost,
  publish,
  getNotifications,
  markRead,
  getMyPosts,
  getMyComments,
  getMyCommentThreads,
  getFavorites,
  getTopics,
  getViewData,
  createReport,
  submitAppeal,
  getAiHistory,
  aiChat,
  aiPresence,
  config
};
