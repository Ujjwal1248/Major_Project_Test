import { useState, useEffect, useRef } from 'react'
import { useNavigate, useLocation } from 'react-router-dom'
import { motion, AnimatePresence } from 'framer-motion'
import {
  LayoutDashboard,
  Package,
  SlidersHorizontal,
  ShoppingCart,
  ClipboardCheck,
  BarChart3,
  FileText,
  LogOut,
  Menu,
  X,
  Bell,
  BellRing,
  Settings,
  User,
  ChevronDown,
  Zap,
  Search,
  Moon,
  Sun,
  ChevronRight,
  Home,
  Building2,
  TrendingUp,
  AlertTriangle,
  Tags,
  Truck,
  Bot,
  BrainCircuit,
  Activity,
  PanelLeftClose,
  PanelLeftOpen
} from 'lucide-react'
import { APP_NAME } from '../config'
import api from '../api/axios'
import { clearAuthToken } from '../api/authStorage'

export function ModernDashboardLayout({ children }) {
  const navigate = useNavigate()
  const location = useLocation()
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [mobileOpen, setMobileOpen] = useState(false)
  const [profileMenuOpen, setProfileMenuOpen] = useState(false)
  const [notificationsOpen, setNotificationsOpen] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [darkMode, setDarkMode] = useState(() => {
    const saved = localStorage.getItem('darkMode')
    if (saved !== null) return saved === 'true'
    return window.matchMedia('(prefers-color-scheme: dark)').matches
  })
  const profileMenuRef = useRef(null)
  const notificationsRef = useRef(null)

  const user = JSON.parse(localStorage.getItem('user') || '{}')

  useEffect(() => {
    const html = document.documentElement
    darkMode ? html.classList.add('dark') : html.classList.remove('dark')
    localStorage.setItem('darkMode', darkMode)
  }, [darkMode])

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (profileMenuRef.current && !profileMenuRef.current.contains(e.target)) setProfileMenuOpen(false)
      if (notificationsRef.current && !notificationsRef.current.contains(e.target)) setNotificationsOpen(false)
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])

  useEffect(() => {
    const handleKey = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') { e.preventDefault(); setSearchOpen(p => !p) }
      if (e.key === 'Escape') { setSearchOpen(false); setProfileMenuOpen(false); setNotificationsOpen(false) }
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [])

  // Close mobile sidebar on route change
  useEffect(() => { setMobileOpen(false) }, [location.pathname])

  const getMenuItems = () => {
    const items = {
      admin: [
        { icon: LayoutDashboard, label: 'Dashboard',      path: '/admin',           group: 'Overview' },
        { icon: BellRing,       label: 'Notification Center', path: '/notifications', group: 'Overview' },
        { icon: Settings,       label: 'Notification settings', path: '/notification-settings', group: 'Overview' },
        { icon: BarChart3,       label: 'Analytics',      path: '/analytics',       group: 'Insights' },
        { icon: Tags,            label: 'Competitive Pricing', path: '/competitive-pricing', group: 'Insights' },
        { icon: FileText,        label: 'Reports',        path: '/reports',         group: 'Insights' },
        { icon: Building2,       label: 'Company',        path: '/company-profile', group: 'Insights' },
        { icon: Bot,             label: 'Business Assistant', path: '/business-assistant', group: 'Insights' },
        { icon: Package,         label: 'Products',       path: '/products',        group: 'Operations' },
        { icon: Truck,           label: 'Purchasing',     path: '/purchasing',      group: 'Operations' },
        { icon: ClipboardCheck, label: 'Purchase approvals', path: '/purchase-requests', group: 'Operations' },
        { icon: TrendingUp,      label: 'Sales History',  path: '/sales',           group: 'Operations' },
        { icon: ShoppingCart,    label: 'Billing / POS',  path: '/billing',         group: 'Operations' },
        { icon: SlidersHorizontal,label:'Inventory',      path: '/inventory',       group: 'Operations' },
        { icon: BrainCircuit,    label: 'Inventory intelligence', path: '/inventory-intelligence', group: 'Insights' },
        { icon: Activity,        label: 'Inventory simulator', path: '/inventory-simulator', group: 'Insights' },
      ],
      staff: [
        { icon: LayoutDashboard,  label: 'Dashboard',    path: '/staff',           group: 'Overview' },
        { icon: BellRing,         label: 'Notification Center', path: '/notifications', group: 'Overview' },
        { icon: Building2,        label: 'Company',      path: '/company-profile', group: 'Operations' },
        { icon: Bot,              label: 'Business Assistant', path: '/business-assistant', group: 'Operations' },
        { icon: Tags,              label: 'Competitive Pricing', path: '/competitive-pricing', group: 'Operations' },
        { icon: Package,          label: 'Products',     path: '/products',        group: 'Operations' },
        { icon: Truck,            label: 'Purchasing',   path: '/purchasing',      group: 'Operations' },
        { icon: ClipboardCheck,   label: 'Purchase approvals', path: '/purchase-requests', group: 'Operations' },
        { icon: TrendingUp,       label: 'Sales History',path: '/sales',           group: 'Operations' },
        { icon: ShoppingCart,     label: 'Billing / POS',path: '/billing',         group: 'Operations' },
        { icon: SlidersHorizontal,label: 'Inventory',   path: '/inventory',       group: 'Operations' },
        { icon: BrainCircuit,    label: 'Inventory intelligence', path: '/inventory-intelligence', group: 'Operations' },
      ],
      customer: [
        { icon: Home,         label: 'Home',       path: '/client',  group: 'Main' },
        { icon: User,         label: 'Profile',    path: '/profile', group: 'Account' },
      ]
    }
    return items[user.role] || items.customer
  }

  const menuItems = getMenuItems()
  const groupedItems = menuItems.reduce((acc, item) => {
    const g = item.group || 'Navigation'
    if (!acc[g]) acc[g] = []
    acc[g].push(item)
    return acc
  }, {})

  const isActive = (path) => location.pathname === path || location.pathname.startsWith(path + '/')
  const routeLabel = location.pathname.split('/')[1]
    ?.replace(/-/g, ' ')
    .replace(/\b\w/g, character => character.toUpperCase())
  const currentSection = menuItems.find(item => isActive(item.path))?.label
    || routeLabel
    || 'Dashboard'

  const handleLogout = () => {
    clearAuthToken()
    localStorage.removeItem('user')
    navigate('/login')
  }

  const [notifications, setNotifications] = useState([])
  const [notificationsLoading, setNotificationsLoading] = useState(false)
  const [notificationsError, setNotificationsError] = useState('')
  const [unreadCount, setUnreadCount] = useState(0)

  const fetchNotifications = async () => {
    if (!['admin', 'staff'].includes(user.role)) return
    try {
      setNotificationsLoading(true)
      setNotificationsError('')
      const response = await api.get('/notifications')
      setNotifications((response.data.notifications || []).slice(0, 10))
      setUnreadCount(Number(response.data.unread_count || 0))
    } catch (error) {
      setNotificationsError('Notifications could not be loaded.')
    } finally {
      setNotificationsLoading(false)
    }
  }

  useEffect(() => {
    fetchNotifications()
  }, [location.pathname])

  useEffect(() => {
    if (!notificationsOpen) return
    fetchNotifications()
    const interval = window.setInterval(fetchNotifications, 30000)
    return () => window.clearInterval(interval)
  }, [notificationsOpen])

  const markNotificationRead = async (id) => {
    try {
      await api.put(`/notifications/${id}/read`)
      setNotifications(current => current.map(item => item.id === id ? { ...item, is_read: true } : item))
      setUnreadCount(current => Math.max(0, current - 1))
    } catch {
      setNotificationsError('Notification could not be updated.')
    }
  }

  const markAllNotificationsRead = async () => {
    try {
      await api.put('/notifications/read-all')
      setNotifications(current => current.map(item => ({ ...item, is_read: true })))
      setUnreadCount(0)
    } catch {
      setNotificationsError('Notifications could not be updated.')
    }
  }

  const notificationType = (message) => {
    const text = String(message || '').toLowerCase()
    if (text.includes('low stock') || text.includes('expiry') || text.includes('alert') || text.includes('critical') || text.includes('stockout') || text.includes('overdue')) return 'warning'
    if (text.includes('order') || text.includes('sale') || text.includes('success')) return 'success'
    return 'info'
  }

  const notificationTitle = (message) => {
    const type = notificationType(message)
    return type === 'warning' ? 'Attention needed' : type === 'success' ? 'Activity update' : 'Workspace update'
  }

  const notifIconBg = { warning: 'bg-warning-100 dark:bg-warning-900/30 text-warning-600',
                        success: 'bg-success-100 dark:bg-success-900/30 text-success-600',
                        info:    'bg-accent-100 dark:bg-accent-900/30 text-accent-600'    }

  const SidebarContent = ({ collapsed }) => (
    <>
      {/* Logo */}
      <div className={`flex items-center ${collapsed ? 'justify-center px-4' : 'px-5'} py-4 border-b border-gray-100 dark:border-slate-800`}>
        <img
          src="/orvix-logo.jpg"
          width="660"
          height="230"
          alt={`${APP_NAME} — Smarter Stock. Stronger Business.`}
          title={APP_NAME}
          className={collapsed ? 'h-9 w-9 object-cover object-left' : 'h-12 w-[138px] object-contain'}
        />
      </div>

      {/* Navigation */}
      <nav className="flex-1 px-3 py-4 space-y-6 overflow-y-auto custom-scrollbar">
        {Object.entries(groupedItems).map(([groupName, items]) => (
          <div key={groupName}>
            <AnimatePresence>
              {!collapsed && (
                <motion.p
                  key={`label-${groupName}`}
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  className="text-[10px] font-bold uppercase tracking-widest text-gray-400 dark:text-slate-600 px-3 mb-2"
                >
                  {groupName}
                </motion.p>
              )}
            </AnimatePresence>
            <div className="space-y-0.5">
              {items.map((item) => {
                const Icon = item.icon
                const active = isActive(item.path)
                return (
                  <button
                    key={item.path}
                    onClick={() => navigate(item.path)}
                    title={collapsed ? item.label : undefined}
                    className={`nav-item w-full ${active ? 'active' : ''} ${collapsed ? 'justify-center px-2' : ''}`}
                  >
                    {active && !collapsed && (
                      <span className="absolute left-0 top-1/2 -translate-y-1/2 w-1 h-6 bg-primary-600 dark:bg-primary-400 rounded-r-full" />
                    )}
                    <Icon
                      size={18}
                      className={`flex-shrink-0 ${active
                        ? 'text-primary-600 dark:text-primary-400'
                        : 'text-gray-400 dark:text-slate-500'
                      }`}
                    />
                    <AnimatePresence mode="wait">
                      {!collapsed && (
                        <motion.span
                          key="label"
                          initial={{ opacity: 0, width: 0 }}
                          animate={{ opacity: 1, width: 'auto' }}
                          exit={{ opacity: 0, width: 0 }}
                          transition={{ duration: 0.15 }}
                          className="flex-1 text-left truncate"
                        >
                          {item.label}
                        </motion.span>
                      )}
                    </AnimatePresence>
                    {active && !collapsed && (
                      <ChevronRight size={14} className="text-primary-400 flex-shrink-0" />
                    )}
                  </button>
                )
              })}
            </div>
          </div>
        ))}
      </nav>

      {/* User info at bottom */}
      <div className="border-t border-gray-100 dark:border-slate-800 p-3">
        <button
          onClick={handleLogout}
          title={collapsed ? 'Sign Out' : undefined}
          className={`nav-item w-full text-danger-600 dark:text-danger-400 hover:bg-danger-50 dark:hover:bg-danger-900/20 hover:text-danger-700 ${collapsed ? 'justify-center px-2' : ''}`}
        >
          <LogOut size={18} className="flex-shrink-0" />
          {!collapsed && <span>Sign Out</span>}
        </button>
      </div>
    </>
  )

  return (
    <div className="orvix-shell flex h-screen overflow-hidden">

      {/* ── Desktop Sidebar ── */}
      <motion.aside
        initial={false}
        animate={{ width: sidebarOpen ? 264 : 72 }}
        transition={{ duration: 0.25, ease: 'easeInOut' }}
        className="orvix-sidebar hidden md:flex flex-col bg-white dark:bg-dark-card border-r border-gray-100 dark:border-slate-800 z-40 overflow-hidden flex-shrink-0"
      >
        {/* Top gradient accent bar */}
        <div className="h-px bg-primary-600 flex-shrink-0" />
        <SidebarContent collapsed={!sidebarOpen} />
      </motion.aside>

      {/* ── Mobile Sidebar Overlay ── */}
      <AnimatePresence>
        {mobileOpen && (
          <>
            <motion.div
              key="overlay"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setMobileOpen(false)}
              className="fixed inset-0 bg-black/50 z-40 md:hidden backdrop-blur-sm"
            />
            <motion.aside
              key="mobile-sidebar"
              initial={{ x: -264 }}
              animate={{ x: 0 }}
              exit={{ x: -264 }}
              transition={{ duration: 0.25, ease: 'easeInOut' }}
              className="fixed left-0 top-0 h-full w-[264px] flex flex-col bg-white dark:bg-dark-card border-r border-gray-100 dark:border-slate-800 shadow-xl z-50 md:hidden"
            >
              <div className="h-px bg-primary-600 flex-shrink-0" />
              <SidebarContent collapsed={false} />
            </motion.aside>
          </>
        )}
      </AnimatePresence>

      {/* ── Main Content ── */}
      <div className="flex-1 flex flex-col overflow-hidden min-w-0">

        {/* ── Topbar / Navbar ── */}
        <header className="orvix-topbar flex-shrink-0 h-16 bg-white dark:bg-dark-card border-b border-gray-100 dark:border-slate-800 sticky top-0 z-30">
          <div className="h-full px-4 flex items-center justify-between gap-4">

            {/* Left: Toggle + Search */}
            <div className="flex items-center gap-3 min-w-0">
              {/* Desktop: collapse toggle */}
              <button
                onClick={() => setSidebarOpen(!sidebarOpen)}
                className="btn-icon hidden md:flex"
                aria-label="Toggle sidebar"
              >
                {sidebarOpen
                  ? <PanelLeftClose size={18} />
                  : <PanelLeftOpen size={18} />}
              </button>

              {/* Mobile: hamburger */}
              <button
                onClick={() => setMobileOpen(!mobileOpen)}
                className="btn-icon md:hidden"
                aria-label="Open menu"
              >
                <Menu size={18} />
              </button>

              {/* Search bar */}
              <AnimatePresence mode="wait">
                {searchOpen ? (
                  <motion.div
                    key="search-open"
                    initial={{ width: 40, opacity: 0 }}
                    animate={{ width: 320, opacity: 1 }}
                    exit={{ width: 40, opacity: 0 }}
                    transition={{ duration: 0.2 }}
                    className="relative hidden sm:block"
                  >
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                    <input
                      autoFocus
                      type="text"
                      placeholder="Search anything..."
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && searchQuery.trim()) {
                          const target = user.role === 'customer' ? '/client' : '/products'
                          navigate(`${target}?search=${encodeURIComponent(searchQuery.trim())}`)
                          setSearchOpen(false)
                        }
                      }}
                      className="input pl-9 pr-9 py-2 text-sm"
                    />
                    <button
                      onClick={() => { setSearchOpen(false); setSearchQuery('') }}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 dark:hover:text-slate-300"
                    >
                      <X size={14} />
                    </button>
                  </motion.div>
                ) : (
                  <motion.button
                    key="search-closed"
                    onClick={() => setSearchOpen(true)}
                    className="hidden sm:flex items-center gap-2 px-3 py-2 rounded-xl text-sm text-gray-500 dark:text-slate-400 bg-gray-50 dark:bg-slate-800 hover:bg-gray-100 dark:hover:bg-slate-700 border border-gray-200 dark:border-slate-700 transition-all duration-200"
                  >
                    <Search size={14} />
                    <span className="hidden lg:block">Search...</span>
                    <kbd className="hidden lg:inline-flex items-center px-1.5 py-0.5 text-[10px] font-medium bg-white dark:bg-slate-700 border border-gray-200 dark:border-slate-600 rounded text-gray-500 dark:text-slate-400">
                      ⌘K
                    </kbd>
                  </motion.button>
                )}
              </AnimatePresence>
            </div>

            {/* Right: Actions */}
            <div className="flex items-center gap-1.5 flex-shrink-0">
              <button
                onClick={() => navigate(user.role === 'customer' ? '/profile' : '/products')}
                className="btn-primary hidden sm:inline-flex px-3 py-2 text-xs"
              >
                <Zap size={14} /> {user.role === 'customer' ? 'My profile' : 'Quick action'}
              </button>

              {/* Dark mode toggle */}
              <button
                onClick={() => setDarkMode(!darkMode)}
                className="btn-icon"
                aria-label="Toggle theme"
              >
                {darkMode
                  ? <Sun size={18} className="text-warning-500" />
                  : <Moon size={18} className="text-gray-500" />
                }
              </button>

              {/* Notifications */}
              <div className={user.role === 'customer' ? 'hidden' : 'relative'} ref={notificationsRef}>
                <button
                  onClick={() => setNotificationsOpen(!notificationsOpen)}
                  className="btn-icon relative"
                  aria-label="Notifications"
                >
                  <Bell size={18} className="text-gray-500 dark:text-slate-400" />
                  {unreadCount > 0 && (
                    <span className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] bg-danger-500 text-white text-[10px] font-bold rounded-full flex items-center justify-center px-1">
                      {unreadCount}
                    </span>
                  )}
                </button>

                <AnimatePresence>
                  {notificationsOpen && (
                    <motion.div
                      initial={{ opacity: 0, y: 8, scale: 0.96 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={{ opacity: 0, y: 8, scale: 0.96 }}
                      transition={{ duration: 0.15 }}
                      className="absolute right-0 mt-2 w-80 card shadow-xl z-50 overflow-hidden"
                    >
                      <div className="px-4 py-3 border-b border-gray-100 dark:border-slate-700 flex items-center justify-between">
                        <h3 className="text-sm font-semibold text-gray-900 dark:text-slate-100">Notifications</h3>
                        {unreadCount > 0 && (
                          <span className="badge badge-primary">{unreadCount} new</span>
                        )}
                      </div>
                      <div className="max-h-80 overflow-y-auto divide-y divide-gray-50 dark:divide-slate-700/60">
                        {notificationsLoading ? (
                          <div className="px-4 py-8 text-center text-sm text-gray-500 dark:text-slate-400">
                            <span className="spinner mx-auto mb-2 block" />Loading notifications...
                          </div>
                        ) : notificationsError ? (
                          <div className="px-4 py-8 text-center text-sm text-danger-600 dark:text-danger-400">{notificationsError}</div>
                        ) : notifications.length ? notifications.map((n) => (
                          <div
                            key={n.id}
                            onClick={() => !n.is_read && markNotificationRead(n.id)}
                            className={`px-4 py-3.5 flex items-start gap-3 cursor-pointer hover:bg-gray-50 dark:hover:bg-slate-700/50 transition-colors ${!n.is_read ? 'bg-primary-50/40 dark:bg-primary-950/20' : ''}`}
                          >
                            <div className={`w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0 ${notifIconBg[notificationType(n.message)] || notifIconBg.info}`}>
                              {notificationType(n.message) === 'warning' ? <AlertTriangle size={14} />
                               : notificationType(n.message) === 'success' ? <ShoppingCart size={14} />
                               : <Bell size={14} />}
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-2">
                                <p className="text-sm font-medium text-gray-900 dark:text-slate-100 truncate">{n.title || notificationTitle(n.message)}</p>
                                {!n.is_read && <div className="w-1.5 h-1.5 bg-primary-500 rounded-full flex-shrink-0" />}
                              </div>
                              <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5 line-clamp-2">{n.message || ''}</p>
                              <p className="text-[10px] text-gray-400 dark:text-slate-500 mt-1">{new Date(n.created_at).toLocaleString()}</p>
                            </div>
                          </div>
                        )) : (
                          <div className="px-4 py-8 text-center text-sm text-gray-500 dark:text-slate-400">You’re all caught up.</div>
                        )}
                      </div>
                      <div className="px-4 py-3 border-t border-gray-100 dark:border-slate-700">
                        <div className="flex items-center justify-between gap-3">
                          <button onClick={markAllNotificationsRead} disabled={!unreadCount} className="text-xs text-primary-600 dark:text-primary-400 font-semibold hover:text-primary-700 dark:hover:text-primary-300 disabled:opacity-50 transition-colors">
                            Mark all as read
                          </button>
                          <button onClick={() => { navigate('/notifications'); setNotificationsOpen(false) }} className="text-xs text-primary-600 dark:text-primary-400 font-semibold hover:text-primary-700 dark:hover:text-primary-300 transition-colors">
                            View Notification Center
                          </button>
                        </div>
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>

              {/* Divider */}
              <div className="w-px h-6 bg-gray-200 dark:bg-slate-700 mx-1" />

              {/* Profile */}
              <div className="relative" ref={profileMenuRef}>
                <button
                  onClick={() => setProfileMenuOpen(!profileMenuOpen)}
                  className="flex items-center gap-2.5 pl-2 pr-3 py-1.5 rounded-xl hover:bg-gray-50 dark:hover:bg-slate-800 transition-all duration-200"
                >
                  <div className="relative">
                    <div className="w-8 h-8 bg-gradient-to-br from-primary-600 to-primary-400 rounded-full flex items-center justify-center text-white text-sm font-bold shadow-sm">
                      {user.name?.[0]?.toUpperCase() || 'U'}
                    </div>
                    <span className="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 bg-success-500 border-2 border-white dark:border-dark-card rounded-full" />
                  </div>
                  <div className="hidden lg:flex flex-col items-start">
                    <span className="text-sm font-semibold text-gray-800 dark:text-slate-200 leading-none">
                      {user.name?.split(' ')[0] || 'User'}
                    </span>
                    <span className="text-[10px] text-gray-400 dark:text-slate-500 capitalize mt-0.5 leading-none">{user.role || 'staff'}</span>
                  </div>
                  <ChevronDown size={14} className={`text-gray-400 transition-transform ${profileMenuOpen ? 'rotate-180' : ''}`} />
                </button>

                <AnimatePresence>
                  {profileMenuOpen && (
                    <motion.div
                      initial={{ opacity: 0, y: 8, scale: 0.96 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={{ opacity: 0, y: 8, scale: 0.96 }}
                      transition={{ duration: 0.15 }}
                      className="absolute right-0 mt-2 w-60 card shadow-xl z-50 overflow-hidden"
                    >
                      {/* Header */}
                      <div className="px-4 py-4 bg-gradient-to-br from-primary-50 to-accent-50 dark:from-primary-950/40 dark:to-accent-950/20 border-b border-gray-100 dark:border-slate-700">
                        <div className="flex items-center gap-3">
                          <div className="w-10 h-10 bg-gradient-to-br from-primary-600 to-primary-400 rounded-full flex items-center justify-center text-white font-bold shadow-primary">
                            {user.name?.[0]?.toUpperCase() || 'U'}
                          </div>
                          <div className="min-w-0">
                            <p className="font-semibold text-gray-900 dark:text-slate-100 truncate">{user.name || 'User'}</p>
                            <div className="flex items-center gap-1.5 mt-0.5">
                              <span className="w-1.5 h-1.5 bg-success-500 rounded-full" />
                              <p className="text-xs text-gray-500 dark:text-slate-400 capitalize">{user.role || 'staff'}</p>
                            </div>
                          </div>
                        </div>
                      </div>

                      {/* Menu Items */}
                      <div className="p-1.5">
                        {[
                          { icon: User, label: 'My Profile', path: '/profile' },
                          ...(user.role === 'admin' || user.role === 'staff')
                            ? [{ icon: BellRing, label: 'Notification Center', path: '/notifications' }]
                            : [],
                          ...(user.role === 'admin')
                            ? [{ icon: Settings, label: 'Notification settings', path: '/notification-settings' }]
                            : [],
                          ...(user.role === 'admin' || user.role === 'staff')
                            ? [{ icon: Building2, label: 'Company Profile', path: '/company-profile' }]
                            : [],
                        ].map(item => (
                          <button
                            key={item.label}
                            onClick={() => { navigate(item.path); setProfileMenuOpen(false) }}
                            className="w-full flex items-center gap-2.5 px-3 py-2.5 text-sm text-gray-700 dark:text-slate-300 hover:bg-gray-50 dark:hover:bg-slate-700 hover:text-primary-600 dark:hover:text-primary-400 rounded-lg transition-colors"
                          >
                            <item.icon size={15} />
                            {item.label}
                          </button>
                        ))}
                      </div>

                      <div className="h-px bg-gray-100 dark:bg-slate-700 mx-3" />

                      <div className="p-1.5">
                        <button
                          onClick={handleLogout}
                          className="w-full flex items-center gap-2.5 px-3 py-2.5 text-sm text-danger-600 dark:text-danger-400 hover:bg-danger-50 dark:hover:bg-danger-900/20 rounded-lg transition-colors"
                        >
                          <LogOut size={15} />
                          Sign Out
                        </button>
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            </div>
          </div>
        </header>

        {/* ── Page Content ── */}
        <main className="orvix-content flex-1 overflow-auto">
          <motion.div
            key={location.pathname}
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.3, ease: [0.4, 0, 0.2, 1] }}
            className="p-5 md:p-6 lg:p-8 max-w-[1440px] mx-auto w-full min-h-full"
          >
            <div aria-label="Breadcrumb" className="mb-5 flex items-center gap-2 text-xs font-medium text-gray-400 dark:text-slate-500">
              <Home size={13} />
              <span>Workspace</span>
              <ChevronRight size={13} />
              <span className="text-gray-600 dark:text-slate-300">{currentSection}</span>
            </div>
            <motion.div
              key={`page-${location.pathname}`}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
              className="orvix-page"
            >
              {children}
            </motion.div>
          </motion.div>
        </main>
      </div>
    </div>
  )
}

/* ── Reusable Card ── */
export function ModernCard({ children, className = '', hover = true, padding = 'lg' }) {
  const paddings = { sm: 'p-4', md: 'p-5', lg: 'p-6', xl: 'p-8', none: '' }
  return (
    <motion.div
      whileHover={hover ? { y: -2 } : {}}
      transition={{ duration: 0.2 }}
      className={`card ${paddings[padding]} ${className}`}
    >
      {children}
    </motion.div>
  )
}

export default ModernDashboardLayout
