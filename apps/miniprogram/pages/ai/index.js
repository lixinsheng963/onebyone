const api = require('../../utils/api');

Page({
  data: {
    messages: [],
    input: '',
    sending: false,
    loading: true,
    scrollIntoView: '',
    error: ''
  },

  onLoad() {
    if (!wx.getStorageSync('campus_token')) {
      wx.reLaunch({ url: '/pages/auth/index' });
      return;
    }
    this.loadHistory();
  },

  onShow() {
    api.aiPresence(true).catch(() => undefined);
    this._presenceTimer = setInterval(() => {
      api.aiPresence(true).catch(() => undefined);
    }, 30000);
  },

  onHide() {
    this.clearPresence();
    api.aiPresence(false).catch(() => undefined);
  },

  onUnload() {
    this.clearPresence();
    api.aiPresence(false).catch(() => undefined);
  },

  clearPresence() {
    if (this._presenceTimer) {
      clearInterval(this._presenceTimer);
      this._presenceTimer = null;
    }
  },

  async loadHistory() {
    try {
      const data = await api.getAiHistory();
      this.setData({
        messages: (data.items || []).map((item) => this.decorate(item)),
        loading: false
      });
      this.scrollToBottom();
    } catch (error) {
      this.setData({ loading: false, error: '对话记录加载失败' });
    }
  },

  decorate(message) {
    return Object.assign({}, message, {
      citations: (message.citations || []).map((citation) => Object.assign({}, citation, {
        dateText: this.formatDate(citation.createdAt)
      }))
    });
  },

  formatDate(value) {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return `${date.getMonth() + 1}月${date.getDate()}日`;
  },

  onInput(event) {
    this.setData({ input: event.detail.value });
  },

  async onSend() {
    const text = String(this.data.input || '').trim();
    if (!text || this.data.sending) return;
    const now = Date.now();
    const userMessage = {
      id: `local-${now}`,
      role: 'user',
      content: text,
      citations: [],
      createdAt: new Date().toISOString()
    };
    this.setData({
      messages: this.data.messages.concat(userMessage),
      input: '',
      sending: true,
      error: ''
    });
    this.scrollToBottom();
    try {
      const result = await api.aiChat(text);
      const reply = {
        id: `ai-${now}`,
        role: 'assistant',
        content: result.answer,
        citations: (result.citations || []).map((citation) => Object.assign({}, citation, {
          dateText: this.formatDate(citation.createdAt)
        })),
        createdAt: new Date().toISOString()
      };
      this.setData({ messages: this.data.messages.concat(reply), sending: false });
      this.scrollToBottom();
    } catch (error) {
      this.setData({ sending: false, error: (error && error.message) || 'AI 暂时没有回应' });
    }
  },

  scrollToBottom() {
    setTimeout(() => {
      this.setData({ scrollIntoView: 'message-end' });
    }, 60);
  },

  onOpenPost(event) {
    const postId = event.currentTarget.dataset.id;
    if (postId) wx.navigateTo({ url: `/pages/post/detail?id=${postId}` });
  },

  onBack() {
    wx.navigateBack({ fail: () => wx.switchTab({ url: '/pages/home/index' }) });
  }
});
