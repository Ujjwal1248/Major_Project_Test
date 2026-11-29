import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom'
import { motion, AnimatePresence } from 'framer-motion'
import Login from './pages/Login'
import Register from './pages/Register'
import ModernDashboard from './pages/ModernDashboard'
import StaffDashboard from './pages/StaffDashboard'
import ClientDashboard from './pages/ClientDashboard'
import ModernBilling from './pages/ModernBilling'
import Sales from './pages/Sales'
import PurchaseApproval from './pages/PurchaseApproval'
import Products from './pages/Products'
import Inventory from './pages/Inventory'
import InventoryIntelligence from './pages/InventoryIntelligence'
import Analytics from './pages/Analytics'
import Reports from './pages/Reports'
import Profile from './pages/Profile'
import CompanyProfile from './pages/CompanyProfile'
import CompetitivePricing from './pages/CompetitivePricing'
import Purchasing from './pages/Purchasing'
import BusinessAssistant from './pages/BusinessAssistant'
import { ModernDashboardLayout } from './components/ModernDashboardLayout'
import { ToastContainer } from './components/Toast'
import { getAuthToken } from './api/authStorage'
import './App.css'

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
            <Route path="/login" element={<Login />} />
            <Route path="/register" element={<Register />} />

            {/* Admin Routes */}
            <Route
              path="/admin"
              element={
                <ProtectedRoute allowedRoles={['admin']}>
                  <ModernDashboardLayout>
                    <ModernDashboard />
                  </ModernDashboardLayout>
                </ProtectedRoute>
              }
            />

            {/* Staff Routes */}
            <Route
              path="/staff"
              element={
                <ProtectedRoute allowedRoles={['admin', 'staff']}>
                  <ModernDashboardLayout>
                    <StaffDashboard />
                  </ModernDashboardLayout>
                </ProtectedRoute>
              }
            />

            {/* Products Route */}
            <Route
              path="/products"
              element={
                <ProtectedRoute allowedRoles={['admin', 'staff']}>
                  <ModernDashboardLayout>
                    <Products />
                  </ModernDashboardLayout>
                </ProtectedRoute>
              }
            />
            <Route
              path="/inventory"
              element={
                <ProtectedRoute allowedRoles={['admin', 'staff']}>
                  <ModernDashboardLayout>
                    <Inventory />
                  </ModernDashboardLayout>
                </ProtectedRoute>
              }
            />
            <Route
              path="/inventory-intelligence"
              element={
                <ProtectedRoute allowedRoles={['admin', 'staff']}>
                  <ModernDashboardLayout>
                    <InventoryIntelligence />
                  </ModernDashboardLayout>
                </ProtectedRoute>
              }
            />
            <Route path="/competitive-pricing" element={<ProtectedRoute allowedRoles={['admin', 'staff']}><ModernDashboardLayout><CompetitivePricing /></ModernDashboardLayout></ProtectedRoute>} />
            <Route path="/competitive-pricing/:productId" element={<ProtectedRoute allowedRoles={['admin', 'staff']}><ModernDashboardLayout><CompetitivePricing /></ModernDashboardLayout></ProtectedRoute>} />
            <Route path="/purchasing" element={<ProtectedRoute allowedRoles={['admin', 'staff']}><ModernDashboardLayout><Purchasing /></ModernDashboardLayout></ProtectedRoute>} />
            <Route path="/business-assistant" element={<ProtectedRoute allowedRoles={['admin', 'staff']}><ModernDashboardLayout><BusinessAssistant /></ModernDashboardLayout></ProtectedRoute>} />

            {/* Client Routes */}
            <Route
              path="/client"
              element={
                <ProtectedRoute allowedRoles={['customer']}>
                  <ModernDashboardLayout>
                    <ClientDashboard />
                  </ModernDashboardLayout>
                </ProtectedRoute>
              }
            />

            {/* Billing/POS */}
            <Route
              path="/billing"
              element={
                <ProtectedRoute allowedRoles={['admin', 'staff']}>
                  <ModernDashboardLayout>
                    <ModernBilling />
                  </ModernDashboardLayout>
                </ProtectedRoute>
              }
            />

            {/* Sales History */}
            <Route
              path="/purchase-requests"
              element={
                <ProtectedRoute allowedRoles={['admin', 'staff']}>
                  <ModernDashboardLayout>
                    <PurchaseApproval />
                  </ModernDashboardLayout>
                </ProtectedRoute>
              }
            />

            {/* Sales History */}
            <Route
              path="/sales"
              element={
                <ProtectedRoute allowedRoles={['admin', 'staff']}>
                  <ModernDashboardLayout>
                    <Sales />
                  </ModernDashboardLayout>
                </ProtectedRoute>
              }
            />

            {/* Analytics */}
            <Route
              path="/analytics"
              element={
                <ProtectedRoute allowedRoles={['admin']}>
                  <ModernDashboardLayout>
                    <Analytics />
                  </ModernDashboardLayout>
                </ProtectedRoute>
              }
            />

            {/* Reports */}
            <Route
              path="/reports"
              element={
                <ProtectedRoute allowedRoles={['admin']}>
                  <ModernDashboardLayout>
                    <Reports />
                  </ModernDashboardLayout>
                </ProtectedRoute>
              }
            />

            {/* Profile */}
            <Route
              path="/profile"
              element={
                <ProtectedRoute allowedRoles={['admin', 'staff', 'customer']}>
                  <ModernDashboardLayout>
                    <Profile />
                  </ModernDashboardLayout>
                </ProtectedRoute>
              }
            />

            {/* Company Profile */}
            <Route
              path="/company-profile"
              element={
                <ProtectedRoute allowedRoles={['admin', 'staff']}>
                  <ModernDashboardLayout>
                    <CompanyProfile />
                  </ModernDashboardLayout>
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
