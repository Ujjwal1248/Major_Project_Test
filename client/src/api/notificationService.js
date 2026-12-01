import api from './axios'

export const getNotifications = (params = {}) => api.get('/notifications', { params })
export const getNotificationSettings = () => api.get('/notifications/settings')
export const saveNotificationSettings = (settings) => api.patch('/notifications/settings', settings)
export const getTelegramChats = () => api.get('/notifications/telegram-chats')
export const sendNotificationTestTelegram = () => api.post('/notifications/test-telegram')
export const sendDailyReportNow = () => api.post('/notifications/daily-report')
export const updateNotification = (id, action, data = {}) => api.post(`/notifications/${id}/${action}`, data)
export const retryNotificationDelivery = (id) => api.post(`/notifications/deliveries/${id}/retry`)
