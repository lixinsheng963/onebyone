const api = require('../../utils/api');

const TOPICS = ['校园光影', '食堂测评', '早八生存', '社团活动', '校猫图鉴', '毕业季'];
const LOCATIONS = ['图书馆', '一食堂', '二食堂', '东操场', '大学生活动中心', '教学楼', '东区宿舍'];

Page({
  data: {
    images: [],
    videos: [],
    text: '',
    textLength: 0,
    topics: TOPICS,
    topicOptions: TOPICS,
    customTopics: [],
    deletedTopics: [],
    deleteTopic: '',
    addingTopic: false,
    newTopic: '',
    topic: '',
    locations: LOCATIONS,
    locationIndex: -1,
    location: '',
    latitude: null,
    longitude: null,
    anonymity: false,
    commentsEnabled: true,
    submitting: false,
    draftSaved: false
  },

  onShow() {
    const user = api.getUser();
    if (!user || !user.admittedAt) {
      wx.reLaunch({ url: '/pages/auth/index' });
      return;
    }
    if (!user.school) {
      wx.showModal({
        title: '请先选择学校',
        content: '请到“我的”页面选择学校后再发布内容。',
        showCancel: false,
        confirmText: '去选择',
        success: () => wx.switchTab({ url: '/pages/me/index' })
      });
    }
  },

  onLoad() {
    const savedTopics = wx.getStorageSync('campus_custom_topics');
    const savedDeleted = wx.getStorageSync('campus_deleted_topics');
    const customTopics = Array.isArray(savedTopics) ? savedTopics.slice(0, 12) : [];
    const deletedTopics = Array.isArray(savedDeleted) ? savedDeleted.filter((item) => TOPICS.includes(item)) : [];
    this.setData({
      customTopics,
      deletedTopics,
      topicOptions: this.buildTopicOptions(customTopics, deletedTopics)
    });
    const draft = wx.getStorageSync('campus_draft');
    if (draft) {
      this.setData({
        images: draft.images || [],
        videos: Array.isArray(draft.videos) ? draft.videos : (draft.video ? [draft.video] : []),
        text: draft.text || '',
        textLength: (draft.text || '').length,
        topic: draft.topic || '',
        location: draft.location || '',
        latitude: draft.latitude ?? null,
        longitude: draft.longitude ?? null,
        anonymity: Boolean(draft.anonymity),
        commentsEnabled: draft.commentsEnabled !== false
      });
    }
  },

  onHide() {
    this.saveDraft();
  },

  saveDraft() {
    const { images, videos, text, topic, location, latitude, longitude, anonymity, commentsEnabled } = this.data;
    if (!images.length && !videos.length && !text.trim()) return;
    wx.setStorageSync('campus_draft', { images, videos, text, topic, location, latitude, longitude, anonymity, commentsEnabled });
    this.setData({ draftSaved: true });
  },

  mediaCount() {
    return this.data.images.length + this.data.videos.length;
  },

  chooseMedia() {
    const remain = 9 - this.mediaCount();
    if (remain <= 0) return wx.showToast({ title: '最多 9 个图片或视频', icon: 'none' });
    wx.chooseMedia({
      count: remain,
      mediaType: ['image', 'video'],
      sourceType: ['album', 'camera'],
      sizeType: ['compressed'],
      maxDuration: 120,
      success: (res) => {
        const images = this.data.images.slice();
        const videos = this.data.videos.slice();
        let warning = '';
        const files = res.tempFiles || [];
        for (let i = 0; i < files.length; i += 1) {
          const file = files[i];
          const isVideo = file.fileType === 'video' || (!file.fileType && /\.(mp4|mov)$/i.test(file.tempFilePath || ''));
          if (isVideo) {
            if (videos.length >= 3) {
              warning = '最多添加 3 个视频';
              continue;
            }
            if ((file.size || 0) > 100 * 1024 * 1024) {
              warning = '单个视频不能超过 100MB';
              continue;
            }
            if ((file.duration || 0) > 120) {
              warning = '视频时长不能超过 2 分钟';
              continue;
            }
            videos.push({
              tempFilePath: file.tempFilePath,
              size: file.size || 0,
              duration: file.duration || 0,
              thumbTempFilePath: file.thumbTempFilePath || ''
            });
          } else if (images.length + videos.length < 9) {
            images.push(file.tempFilePath);
          }
        }
        this.setData({ images, videos });
        if (warning) wx.showToast({ title: warning, icon: 'none' });
      }
    });
  },

  useDemoImages() {
    const demo = ['/assets/images/post-1.jpg', '/assets/images/post-2.jpg', '/assets/images/post-3.jpg'];
    this.setData({ images: demo.slice(0, Math.max(0, 9 - this.data.videos.length)) });
  },

  removeMedia(e) {
    const index = Number(e.currentTarget.dataset.index);
    const kind = e.currentTarget.dataset.kind;
    if (kind === 'video') {
      const videos = this.data.videos.slice();
      videos.splice(index, 1);
      this.setData({ videos });
      return;
    }
    const images = this.data.images.slice();
    images.splice(index, 1);
    this.setData({ images });
  },

  onInput(e) {
    const text = e.detail.value;
    this.setData({ text, textLength: text.length });
  },

  buildTopicOptions(customTopics, deletedTopics) {
    return TOPICS.filter((item) => !deletedTopics.includes(item)).concat(customTopics);
  },

  onTopic(e) {
    const topic = e.currentTarget.dataset.topic;
    this.setData({ topic: topic === this.data.topic ? '' : topic, deleteTopic: '' });
  },

  onTopicLongPress(e) {
    const topic = e.currentTarget.dataset.topic;
    wx.vibrateShort && wx.vibrateShort({ type: 'light' });
    this.setData({ deleteTopic: topic });
  },

  onTopicInput(e) {
    this.setData({ newTopic: e.detail.value });
  },

  startAddTopic() {
    this.setData({ addingTopic: true, newTopic: '' });
  },

  addTopic() {
    const topic = (this.data.newTopic || '').trim();
    if (!topic) return;
    if (topic.length > 6) return wx.showToast({ title: '话题最多 6 个字', icon: 'none' });
    if (this.data.topicOptions.includes(topic)) {
      this.setData({ topic, addingTopic: false, newTopic: '' });
      return wx.showToast({ title: '已选择这个话题', icon: 'none' });
    }
    if (this.data.customTopics.length >= 12) {
      return wx.showToast({ title: '最多保存 12 个自定义话题', icon: 'none' });
    }
    const customTopics = this.data.customTopics.concat(topic);
    const deletedTopics = this.data.deletedTopics.filter((item) => item !== topic);
    wx.setStorageSync('campus_custom_topics', customTopics);
    wx.setStorageSync('campus_deleted_topics', deletedTopics);
    this.setData({
      customTopics,
      deletedTopics,
      topicOptions: this.buildTopicOptions(customTopics, deletedTopics),
      newTopic: '',
      addingTopic: false,
      topic
    });
  },

  removeTopic(e) {
    const topic = e.currentTarget.dataset.topic;
    const isDefault = TOPICS.includes(topic);
    const customTopics = this.data.customTopics.filter((item) => item !== topic);
    const deletedTopics = isDefault
      ? Array.from(new Set(this.data.deletedTopics.concat(topic)))
      : this.data.deletedTopics;
    wx.setStorageSync('campus_custom_topics', customTopics);
    wx.setStorageSync('campus_deleted_topics', deletedTopics);
    this.setData({
      customTopics,
      deletedTopics,
      topicOptions: this.buildTopicOptions(customTopics, deletedTopics),
      deleteTopic: '',
      topic: this.data.topic === topic ? '' : this.data.topic
    });
  },

  chooseLocation() {
    wx.chooseLocation({
      success: (res) => {
        if (!res || !res.name) return;
        this.setData({
          location: res.name,
          latitude: res.latitude,
          longitude: res.longitude
        });
      },
      fail: (error) => {
        if (error && /auth deny|authorize/i.test(error.errMsg || '')) {
          wx.showModal({
            title: '需要位置权限',
            content: '请在设置中允许使用位置信息，才能选择地图地点。',
            confirmText: '去设置',
            success: (res) => { if (res.confirm) wx.openSetting(); }
          });
        }
      }
    });
  },

  onAnonChange(e) {
    this.setData({ anonymity: e.detail.value });
  },

  onCommentsChange(e) {
    this.setData({ commentsEnabled: e.detail.value });
  },

  onCancel() {
    if (!this.data.images.length && !this.data.videos.length && !this.data.text.trim()) {
      return wx.switchTab({ url: '/pages/home/index' });
    }
    wx.showModal({
      title: '保存草稿？',
      content: '离开后可以继续编辑。',
      confirmText: '保存并离开',
      cancelText: '继续编辑',
      success: (res) => {
        if (res.confirm) {
          this.saveDraft();
          wx.switchTab({ url: '/pages/home/index' });
        }
      }
    });
  },

  async onPublish() {
    if (!api.getUser()) {
      wx.navigateTo({ url: '/pages/auth/index' });
      return;
    }
    if (!this.data.text.trim() && !this.data.images.length && !this.data.videos.length) {
      return wx.showToast({ title: '写点什么或选张图/视频', icon: 'none' });
    }
    if (this.data.submitting) return;
    this.setData({ submitting: true });
    try {
      const mediaIds = [];
      if (api.config.useRemote) {
        const total = this.mediaCount();
        let uploaded = 0;
        for (let i = 0; i < this.data.images.length; i += 1) {
          uploaded += 1;
          wx.showLoading({ title: `上传媒体 ${uploaded}/${total}`, mask: true });
          const media = await api.uploadMedia(this.data.images[i]);
          mediaIds.push(media.id);
        }
        for (let i = 0; i < this.data.videos.length; i += 1) {
          uploaded += 1;
          wx.showLoading({ title: `上传视频 ${uploaded}/${total}`, mask: true });
          const media = await api.uploadMedia(this.data.videos[i].tempFilePath, { kind: 'video' });
          mediaIds.push(media.id);
        }
        wx.hideLoading();
      }
      const localMedia = this.data.images.map((url, index) => ({ url, width: 1000, height: 750, id: `local_${index}`, kind: 'image' }));
      this.data.videos.forEach((video, index) => {
        localMedia.push({
          url: video.tempFilePath,
          width: 0,
          height: 0,
          id: `local_video_${index}`,
          kind: 'video'
        });
      });
      const result = await api.publish({
        text: this.data.text.trim() || (this.data.videos.length ? '分享一段校园视频。' : '分享一张校园日常。'),
        media: localMedia,
        mediaIds,
        topic: this.data.topic,
        location: this.data.location,
        latitude: this.data.latitude,
        longitude: this.data.longitude,
        anonymity: this.data.anonymity,
        commentsEnabled: this.data.commentsEnabled
      });
      wx.removeStorageSync('campus_draft');
      this.setData({ submitting: false, images: [], videos: [], text: '', textLength: 0 });
      wx.showModal({
        title: result.status === 'pending' ? '已提交审核' : '已发布',
        content: result.message || '审核通过后会出现在首页。',
        showCancel: false,
        confirmText: '去看看',
        success: () => wx.switchTab({ url: '/pages/home/index' })
      });
    } catch (error) {
      wx.hideLoading();
      this.setData({ submitting: false });
      wx.showToast({ title: (error && error.message) || '发布失败，请重试', icon: 'none' });
    }
  }
});
