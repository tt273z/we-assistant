export const actions = ['list', 'search', 'save', 'update', 'complete', 'reopen', 'delete'];
export const scopes = ['private', 'shared', 'preference'];
export const preferenceCategories = ['饮食', '影视', '音乐', '游戏', '兴趣', '穿搭', '作息', '餐厅', '旅行'];
export const definition = {
  name: 'we_memory', label: '个人记忆与共同清单',
  description: '查询和维护当前微信的长期记忆。涉及个人情况、两人计划、片单、偏好或推荐时先检索。共享清单每项一条。save 按 scope、category、key 去重覆盖，update 等操作先查 ID。私人记忆仅自己可用，共同记录双方可改，偏好对方只读。',
  parameters: {
    type: 'object', additionalProperties: false, required: ['action'],
    properties: {
      action: { type: 'string', enum: actions },
      scope: { type: 'string', enum: scopes, description: '写入默认 private。明确属于双方用 shared；可共享的本人低敏偏好用 preference。查询留空查全部可见项。' },
      category: { type: 'string', description: `save 必填，清单用稳定分类如电影、购物、旅行。preference 限 ${preferenceCategories.join('、')}。` },
      key: { type: 'string', description: 'save 必填，稳定的条目名或属性名，例如 星际穿越、辣度；不要包含待看、已看等状态。' },
      text: { type: 'string', description: '简短事实或单项清单内容，非聊天原文。' },
      id: { type: 'string', description: '修改、完成、重新打开或删除时使用返回的 ID。' },
      query: { type: 'string', description: '检索分类、条目名和正文的关键词。' },
      status: { type: 'string', enum: ['active', 'completed'], description: '查询筛选：待办 active，完成 completed。' },
      completedMonth: { type: 'string', description: '查询完成月份，格式 YYYY-MM，按北京时间。' },
      offset: { type: 'integer', minimum: 0 },
      notify: { type: 'boolean', description: '仅用户明确要求就本次共同条目变更告知伴侣时设为 true，默认静默。' }
    }
  }
};
