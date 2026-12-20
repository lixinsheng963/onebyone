const api = require('../../utils/api');
const { timeAgo, initial } = require('../../utils/format');

Page({
  data: {
    post: null,
    comments: [],
    loading: true,
    commentText: '',
    replyTarget: null,
    anonymity: false,
    focus: false,
    composerMode: 'text',
    sending: false,
    recording: false,
    recordSeconds: 0,
    transcribing: false,
    user: null,
    error: ''
  },

  onLoad(options) {
    this.postId = options.id;
    this.setData({ focus: options.focus === '1', user: api.getUser(), composerMode: 'text' });
    this.setupRecorder();
    this.load();
    if (options.focus === '1') {
      setTimeout(() => this.setData({ focus: true }), 300);
    }
  },

  onShow() {
    this.setData({ user: api.getUser() });
    if (this._shown) this.load(false);
    this._shown = true;
    this.startCommentPolling();
  },

  onHide() {
    this.stopRecording(true);
    this.stopCommentPolling();
  },

  onUnload() {
    this.stopRecording(true);
    this.stopCommentPolling();
  },

  setupRecorder() {
    if (!wx.getRecorderManager) return;
    const recorder = wx.getRecorderManager();
    recorder.onStart(() => {
      this._recordStarting = false;
      if (!this._holdActive || this._cancelRecording) {
        this._cancelRecording = true;
        try { this.recorder.stop(); } catch (error) {}
        return;
      }
      this.setData({ recording: true, recordSeconds: 0 });
      this.clearRecordTimer();
      this._recordTimer = setInterval(() => {
        this.setData({ recordSeconds: this.data.recordSeconds + 1 });
      }, 1000);
    });
    recorder.onStop((res) => {
      this.clearRecordTimer();
      this._recordStarting = false;
      this._holdActive = false;
      this.setData({ recording: false });
      if (this._cancelRecording || !res.tempFilePath) {
        this._cancelRecording = false;
        return;
      }
      this.sendVoice(res);
    });
    recorder.onError(() => {
      this.clearRecordTimer();
      this._recordStarting = false;
      this._holdActive = false;
      this.setData({ recording: false });
      wx.showToast({ title: '录音失败，请重试', icon: 'none' });
    });
    this.recorder = recorder;
  },

  clearRecordTimer() {
    if (this._recordTimer) {
      clearInterval(this._recordTimer);
      this._recordTimer = null;
    }
  },

  noop() {},

  onToggleVoiceMode() {
    if (this.data.transcribing) {
      wx.showToast({ title: '正在发送语音，请稍候', icon: 'none' });
      return;
    }
    if (!api.getUser()) return this.goAuth();
    if (this.data.composerMode === 'voice') {
      this.stopRecording(true);
      this.setData({ composerMode: 'text', focus: true });
      setTimeout(() => {
        wx.pageScrollTo({ selector: '#inline-composer', duration: 180 });
      }, 80);
      return;
    }
    this.stopRecording(true);
    this.setData({ composerMode: 'voice', focus: false });
    if (wx.hideKeyboard) wx.hideKeyboard();
  },

  onHoldStart() {
    if (this.data.transcribing || this.data.sending) return;
    if (!api.getUser()) return this.goAuth();
    if (!this.recorder) {
      wx.showToast({ title: '当前微信版本不支持录音', icon: 'none' });
      return;
    }
    if (this.data.recording || this._recordStarting) return;
    this._holdActive = true;
    this._cancelRecording = false;
    this._recordStarting = true;
    wx.authorize({
      scope: 'scope.record',
      success: () => {
        if (!this._holdActive) {
          this._recordStarting = false;
          return;
        }
        try {
          this.recorder.start({
            duration: 60000,
            sampleRate: 16000,
            numberOfChannels: 1,
            encodeBitRate: 48000,
            format: 'mp3'
          });
        } catch (error) {
          this._recordStarting = false;
          this._holdActive = false;
          wx.showToast({ title: '无法开始录音', icon: 'none' });
        }
      },
      fail: () => {
        this._recordStarting = false;
        this._holdActive = false;
        wx.showModal({
          title: '需要麦克风权限',
          content: '请允许使用麦克风后再发送语音评论。',
          confirmText: '去设置',
          success: (res) => {
            if (res.confirm) wx.openSetting();
          }
        });
      }
    });
  },

  onHoldEnd() {
    if (!this._holdActive && !this.data.recording && !this._recordStarting) return;
    this._holdActive = false;
    if (this.data.recording) {
      this._cancelRecording = false;
      try { this.recorder.stop(); } catch (error) {}
      return;
    }
    if (this._recordStarting) this._cancelRecording = true;
  },

  onHoldCancel() {
    this._holdActive = false;
    this._cancelRecording = true;
    if (this.data.recording) {
      try { this.recorder.stop(); } catch (error) {}
    }
  },

  stopRecording(cancel) {
    this._holdActive = false;
    if (!this.recorder) return;
    this._cancelRecording = Boolean(cancel);
    if (this.data.recording) {
      try { this.recorder.stop(); } catch (error) {}
    }
  },

  async sendVoice(res) {
    const durationMs = Math.min(
      60000,
      Math.max(0, Math.round(Number(res && res.duration) || Number(this.data.recordSeconds) * 1000 || 0))
    );
    if (durationMs < 1000) {
      wx.showToast({ title: '说话时间太短', icon: 'none' });
      return;
    }
    this.setData({ transcribing: true });
    try {
      // 语音消息必须先保存音频（对方能听到）；转写失败不阻塞语音发布。
      const uploadTask = api.uploadVoice(res.tempFilePath, durationMs);
      const asrTask = api.transcribeAudio(res.tempFilePath, '16k_zh').catch(() => null);
      const [uploaded, result] = await Promise.all([uploadTask, asrTask]);
      if (!uploaded || !uploaded.url) throw new Error('语音上传失败');
      const text = (result && result.text ? String(result.text) : '').trim();
      await api.addComment(this.postId, text || '[语音]', this.data.replyTarget, this.data.anonymity, {
        audioUrl: uploaded.url,
        audioDurationMs: durationMs
      });
      this.setData({ commentText: '', replyTarget: null, recordSeconds: 0, transcribing: false });
      wx.showToast({ title: text ? '语音已发布' : '语音已发布', icon: 'none' });
      await this.refreshComments(true);
      this.startCommentPolling();
    } catch (error) {
      this.setData({ transcribing: false });
      wx.showToast({ title: (error && error.message) || '语音发送失败', icon: 'none' });
    }
  },

  startCommentPolling() {
    if (this._commentTimer) return;
    // AI replies are written asynchronously after the comment is published.
    // Poll only the comment list so the page position never jumps.
    this._commentTimer = setInterval(() => this.refreshComments(), 2500);
  },

  stopCommentPolling() {
    if (this._commentTimer) {
      clearInterval(this._commentTimer);
      this._commentTimer = null;
    }
  },

  commentSignature(comments) {
    return (comments || []).map((item) => `${item.id}:${(item.replies || []).length}`).join('|');
  },

  async refreshComments(force = false) {
    if (this.data.loading) return;
    if (this._refreshing) {
      this._refreshAgain = true;
      return;
    }
    this._refreshing = true;
    try {
      const data = await api.getPost(this.postId);
      if (!data || !data.post) return;
      const comments = (data.comments || []).map((item) => this.decorateComment(item));
      const signature = this.commentSignature(comments);
      if (!force && signature === this._commentSig) return;
      this._commentSig = signature;
      this.setData({
        comments,
        'post.commentCount': data.post.commentCount
      });
    } catch (error) {
      // Silent: a transient polling failure must not disturb the reader.
    } finally {
      this._refreshing = false;
      if (this._refreshAgain) {
        this._refreshAgain = false;
        this.refreshComments(true);
      }
    }
  },

  async load(showLoading = true) {
    this.setData({ loading: showLoading, error: '' });
    try {
      const data = await api.getPost(this.postId);
      if (!data) {
        this.setData({ loading: false, error: '这条内容不存在或已被删除' });
        return;
      }
      const comments = (data.comments || []).map((comment) => this.decorateComment(comment));
      this._commentSig = this.commentSignature(comments);
      this.setData({
        post: this.decoratePost(data.post),
        comments,
        loading: false
      });
      api.getViewData(this.postId).catch(() => {});
    } catch (error) {
      this.setData({ loading: false, error: '网络好像开小差了' });
    }
  },

  decoratePost(post) {
    const copy = Object.assign({}, post);
    copy.author = Object.assign({}, post.author);
    copy.author.initial = initial(copy.author.isAnonymous ? copy.author.alias : copy.author.nickname);
    copy.timeText = timeAgo(copy.time);
    return copy;
  },

  decorateComment(comment) {
    const copy = Object.assign({}, comment);
    copy.author = Object.assign({}, comment.author);
    copy.author.initial = initial(copy.author.isAnonymous ? copy.author.alias : copy.author.nickname);
    copy.timeText = timeAgo(copy.time);
    copy.replies = (comment.replies || []).map((reply) => {
      const item = Object.assign({}, reply);
      item.author = Object.assign({}, reply.author);
      item.author.initial = initial(item.author.isAnonymous ? item.author.alias : item.author.nickname);
      item.timeText = timeAgo(item.time);
      return item;
    });
    return copy;
  },

  onPreview(e) {
    const current = e.currentTarget.dataset.url;
    const urls = (this.data.post.media || [])
      .filter((item) => item.kind !== 'video')
      .map((item) => item.url);
    if (urls.length) wx.previewImage({ current: current || urls[0], urls });
  },

  onLike() {
    if (!api.getUser()) return this.goAuth();
    const nextLiked = !(this.data.post && this.data.post.liked);
    api.toggleLike(this.postId, nextLiked).then(() => this.load(false)).catch(() => wx.showToast({ title: '操作失败', icon: 'none' }));
  },

  onFavorite() {
    if (!api.getUser()) return this.goAuth();
    const nextFavorited = !(this.data.post && this.data.post.favorited);
    api.toggleFavorite(this.postId, nextFavorited).then(() => this.load(false)).catch(() => wx.showToast({ title: '操作失败', icon: 'none' }));
  },

  onFocus() {
    if (!api.getUser()) return this.goAuth();
    this.stopRecording(true);
    this.setData({ composerMode: 'text', focus: true });
    setTimeout(() => {
      wx.pageScrollTo({ selector: '#inline-composer', duration: 220 });
    }, 80);
  },

  onOpenLocation() {
    const post = this.data.post;
    if (!post || !post.latitude || !post.longitude) {
      return wx.showToast({ title: '这条内容没有地图位置', icon: 'none' });
    }
    wx.openLocation({
      latitude: Number(post.latitude),
      longitude: Number(post.longitude),
      name: post.location || '校园地点',
      scale: 17
    });
  },

  onInput(e) {
    this.setData({ commentText: e.detail.value });
  },

  onAnonChange(e) {
    this.setData({ anonymity: e.detail.value });
  },

  onReply(e) {
    if (!api.getUser()) return this.goAuth();
    const comment = e.detail.comment;
    this.stopRecording(true);
    this.setData({
      replyTarget: {
        id: comment.id,
        rootId: e.detail.rootId,
        nickname: comment.author.isAnonymous ? comment.author.alias : comment.author.nickname
      },
      composerMode: 'text',
      focus: true
    });
    setTimeout(() => {
      wx.pageScrollTo({ selector: '#inline-composer', duration: 220 });
    }, 80);
  },

  onCancelReply() {
    this.setData({ replyTarget: null });
  },

  async onSend() {
    if (!api.getUser()) return this.goAuth();
    if (this.data.sending || this.data.recording || this.data.transcribing) return;
    if (this.data.composerMode === 'voice') return;
    const text = (this.data.commentText || '').trim();
    if (!text) return wx.showToast({ title: '写点什么吧', icon: 'none' });
    this.setData({ sending: true });
    try {
      await api.addComment(this.postId, text, this.data.replyTarget, this.data.anonymity);
      this.setData({ commentText: '', replyTarget: null, sending: false });
      wx.showToast({ title: '已发布', icon: 'none' });
      // Refresh only the comment list. Calling load() would swap the whole
      // page to a skeleton and force the reader back to the top.
      await this.refreshComments(true);
      this.startCommentPolling();
    } catch (error) {
      this.setData({ sending: false });
      wx.showToast({ title: (error && error.message) || '发送失败', icon: 'none' });
    }
  },

  onMore() {
    const actions = [];
    if (this.data.post && this.data.post.isMine) {
      actions.push({ label: this.data.post.pinnedAt ? '取消置顶' : '置顶', action: 'pin' });
      actions.push({ label: '删除这条内容', action: 'delete' });
    }
    if (!(this.data.post && this.data.post.isMine)) {
      actions.push({ label: '举报这条内容', action: 'report' });
    }
    actions.push({ label: '复制内容链接', action: 'copy' });
    wx.showActionSheet({
      itemList: actions.map((item) => item.label),
      success: (res) => {
        const action = actions[res.tapIndex] && actions[res.tapIndex].action;
        if (action === 'pin') this.togglePin();
        if (action === 'delete') this.deletePost();
        if (action === 'report') wx.navigateTo({ url: `/pages/report/index?type=post&id=${this.postId}` });
        if (action === 'copy') wx.setClipboardData({ data: `campus://post/${this.postId}` });
      }
    });
  },

  togglePin() {
    const pinned = Boolean(this.data.post && this.data.post.pinnedAt);
    api.pinPost(this.postId, !pinned).then(() => {
      wx.showToast({ title: pinned ? '已取消置顶' : '已置顶', icon: 'none' });
      this.load(false);
    }).catch((error) => {
      const message = (error && error.message) || '置顶失败';
      if (message.includes('置顶条数')) {
        wx.showModal({ title: '置顶已达上限', content: message, showCancel: false, confirmText: '知道了' });
      } else {
        wx.showToast({ title: message, icon: 'none' });
      }
    });
  },

  deletePost() {
    wx.showModal({
      title: '删除这条内容？',
      content: '删除后不可恢复，图片也会从存储中移除。',
      confirmColor: '#b64a3a',
      success: async (res) => {
        if (!res.confirm) return;
        try {
          await api.deletePost(this.postId);
          wx.showToast({ title: '已删除', icon: 'success' });
          setTimeout(() => wx.navigateBack({ fail: () => wx.switchTab({ url: '/pages/home/index' }) }), 500);
        } catch (error) {
          wx.showToast({ title: '删除失败', icon: 'none' });
        }
      }
    });
  },

  onReportComment(e) {
    const comment = e.detail.comment;
    wx.navigateTo({ url: `/pages/report/index?type=comment&id=${comment.id}` });
  },

  goAuth() {
    wx.navigateTo({ url: '/pages/auth/index' });
  },

  onShareAppMessage() {
    if (this.postId) {
      api.recordShare(this.postId).then((res) => {
        if (res && typeof res.count === 'number') this.setData({ 'post.shareCount': res.count });
      }).catch(() => {});
    }
    return {
      title: this.data.post ? this.data.post.text.slice(0, 30) : '校园日常',
      path: `/pages/post/detail?id=${this.postId}`
    };
  }
});
