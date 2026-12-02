import { lazy, Suspense } from 'react'
import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom'
import { AnimatePresence } from 'framer-motion'
import { ModernDashboardLayout } from './components/ModernDashboardLayout'
import { PageSkeleton } from './components/PageSkeleton'
import { ToastContainer } from './components/Toast'
import { getAuthToken } from './api/authStorage'
import './App.css'

const Login = lazy(() => import('./pages/Login'))
const Register = lazy(() => import('./pages/Register'))
const ModernDashboard = lazy(() => import('./pages/ModernDashboard'))
const StaffDashboard = lazy(() => import('./pages/StaffDashboard'))
const ClientDashboard = lazy(() => import('./pages/ClientDashboard'))
const ModernBilling = lazy(() => import('./pages/ModernBilling'))
const Sales = lazy(() => import('./pages/Sales'))
const PurchaseApproval = lazy(() => import('./pages/PurchaseApproval'))
const Products = lazy(() => import('./pages/Products'))
const Inventory = lazy(() => import('./pages/Inventory'))
const InventoryIntelligence = lazy(() => import('./pages/InventoryIntelligence'))
const InventorySimulator = lazy(() => import('./pages/InventorySimulator'))
const Analytics = lazy(() => import('./pages/Analytics'))
const Reports = lazy(() => import('./pages/Reports'))
const Profile = lazy(() => import('./pages/Profile'))
const CompanyProfile = lazy(() => import('./pages/CompanyProfile'))
const CompetitivePricing = lazy(() => import('./pages/CompetitivePricing'))
const Purchasing = lazy(() => import('./pages/Purchasing'))
const BusinessAssistant = lazy(() => import('./pages/BusinessAssistant'))
const Notifications = lazy(() => import('./pages/Notifications'))
const NotificationSettings = lazy(() => import('./pages/NotificationSettings'))

function SuspendedPage({ component: Page, compact = false }) {
  return (
    <Suspense fallback={<PageSkeleton compact={compact} />}>
      <Page />
    </Suspense>
  )
}

// Protected Route Component
const ProtectedRoute = ({ children, allowedRoles = [] }) => {
  const token = getAuthToken()
  const user = JSON.parse(localStorage.getItem('user') || '{}')

  if (!token) {
    return <Navigate to="/login" replace />
  }

  if (allowedRoles.length > 0 && !allowedRoles.includes(user.role)) {
    const redirectPath = user.role === 'admin' ? '/admin' : user.role === 'staff' ? '/staff' : '/client'
    return <Navigate to={redirectPath} replace />
  }

  return children
}

function App() {
  return (
    <>
      <Router>
        <AnimatePresence mode="wait">
          <Routes>
            <Route path="/login" element={<SuspendedPage component={Login} compact />} />
            <Route path="/register" element={<SuspendedPage component={Register} compact />} />

            {/* Admin Routes */}
            <Route
              path="/admin"
              element={
                <ProtectedRoute allowedRoles={['admin']}>
                  <ModernDashboardLayout><SuspendedPage component={ModernDashboard} /></ModernDashboardLayout>
                </ProtectedRoute>
              }
            />

            {/* Staff Routes */}
            <Route
              path="/staff"
              element={
                <ProtectedRoute allowedRoles={['admin', 'staff']}>
                  <ModernDashboardLayout><SuspendedPage component={StaffDashboard} /></ModernDashboardLayout>
                </ProtectedRoute>
              }
            />

            {/* Products Route */}
            <Route
              path="/products"
              element={
                <ProtectedRoute allowedRoles={['admin', 'staff']}>
                  <ModernDashboardLayout><SuspendedPage component={Products} /></ModernDashboardLayout>
                </ProtectedRoute>
              }
            />
            <Route
              path="/inventory"
              element={
                <ProtectedRoute allowedRoles={['admin', 'staff']}>
                  <ModernDashboardLayout><SuspendedPage component={Inventory} /></ModernDashboardLayout>
                </ProtectedRoute>
              }
            />
            <Route
              path="/inventory-intelligence"
              element={
                <ProtectedRoute allowedRoles={['admin', 'staff']}>
                  <ModernDashboardLayout><SuspendedPage component={InventoryIntelligence} /></ModernDashboardLayout>
                </ProtectedRoute>
              }
            />
            <Route
              path="/inventory-simulator"
              element={
                <ProtectedRoute allowedRoles={['admin']}>
                  <ModernDashboardLayout><SuspendedPage component={InventorySimulator} /></ModernDashboardLayout>
                </ProtectedRoute>
              }
            />
            <Route path="/competitive-pricing" element={<ProtectedRoute allowedRoles={['admin', 'staff']}><ModernDashboardLayout><SuspendedPage component={CompetitivePricing} /></ModernDashboardLayout></ProtectedRoute>} />
            <Route path="/competitive-pricing/:productId" element={<ProtectedRoute allowedRoles={['admin', 'staff']}><ModernDashboardLayout><SuspendedPage component={CompetitivePricing} /></ModernDashboardLayout></ProtectedRoute>} />
            <Route path="/purchasing" element={<ProtectedRoute allowedRoles={['admin', 'staff']}><ModernDashboardLayout><SuspendedPage component={Purchasing} /></ModernDashboardLayout></ProtectedRoute>} />
            <Route path="/business-assistant" element={<ProtectedRoute allowedRoles={['admin', 'staff']}><ModernDashboardLayout><SuspendedPage component={BusinessAssistant} /></ModernDashboardLayout></ProtectedRoute>} />
            <Route path="/notifications" element={<ProtectedRoute allowedRoles={['admin', 'staff']}><ModernDashboardLayout><SuspendedPage component={Notifications} /></ModernDashboardLayout></ProtectedRoute>} />
            <Route path="/notification-settings" element={<ProtectedRoute allowedRoles={['admin']}><ModernDashboardLayout><SuspendedPage component={NotificationSettings} /></ModernDashboardLayout></ProtectedRoute>} />

            {/* Client Routes */}
            <Route
              path="/client"
              element={
                <ProtectedRoute allowedRoles={['customer']}>
                  <ModernDashboardLayout><SuspendedPage component={ClientDashboard} /></ModernDashboardLayout>
                </ProtectedRoute>
              }
            />

            {/* Billing/POS */}
            <Route
              path="/billing"
              element={
                <ProtectedRoute allowedRoles={['admin', 'staff']}>
                  <ModernDashboardLayout><SuspendedPage component={ModernBilling} /></ModernDashboardLayout>
                </ProtectedRoute>
              }
            />

            {/* Sales History */}
            <Route
              path="/purchase-requests"
              element={
                <ProtectedRoute allowedRoles={['admin', 'staff']}>
                  <ModernDashboardLayout><SuspendedPage component={PurchaseApproval} /></ModernDashboardLayout>
                </ProtectedRoute>
              }
            />

            {/* Sales History */}
            <Route
              path="/sales"
              element={
                <ProtectedRoute allowedRoles={['admin', 'staff']}>
                  <ModernDashboardLayout><SuspendedPage component={Sales} /></ModernDashboardLayout>
                </ProtectedRoute>
              }
            />

            {/* Analytics */}
            <Route
              path="/analytics"
              element={
                <ProtectedRoute allowedRoles={['admin']}>
                  <ModernDashboardLayout><SuspendedPage component={Analytics} /></ModernDashboardLayout>
                </ProtectedRoute>
              }
            />

            {/* Reports */}
            <Route
              path="/reports"
              element={
                <ProtectedRoute allowedRoles={['admin']}>
                  <ModernDashboardLayout><SuspendedPage component={Reports} /></ModernDashboardLayout>
                </ProtectedRoute>
              }
            />

            {/* Profile */}
            <Route
              path="/profile"
              element={
                <ProtectedRoute allowedRoles={['admin', 'staff', 'customer']}>
                  <ModernDashboardLayout><SuspendedPage component={Profile} /></ModernDashboardLayout>
                </ProtectedRoute>
              }
            />

            {/* Company Profile */}
            <Route
              path="/company-profile"
              element={
                <ProtectedRoute allowedRoles={['admin', 'staff']}>
                  <ModernDashboardLayout><SuspendedPage component={CompanyProfile} /></ModernDashboardLayout>
                </ProtectedRoute>
              }
            />

            {/* Default redirect */}
            <Route path="/" element={<Navigate to="/login" replace />} />
            <Route path="*" element={<Navigate to="/login" replace />} />
          </Routes>
        </AnimatePresence>
      </Router>
      <ToastContainer />
    </>
  )
}

export default App
