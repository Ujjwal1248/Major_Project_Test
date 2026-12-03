import api from './axios'

export const getSimulatorCatalog = async () => {
  const response = await api.get('/inventory-simulator/catalog')
  return response.data
}

export const runInventorySimulation = async (configuration) => {
  const response = await api.post('/inventory-simulator/simulate', configuration)
  return response.data.simulation
}

export const explainInventoryScenario = async (configuration) => {
  const response = await api.post('/inventory-simulator/explain', configuration)
  return response.data
}

export const getSavedScenarios = async () => {
  const response = await api.get('/inventory-simulator/scenarios')
  return response.data.scenarios || []
}

export const saveInventoryScenario = async (name, configuration) => {
  const response = await api.post('/inventory-simulator/scenarios', {
    name,
    configuration
  })
  return response.data.scenario
}

export const generateProductForecast = async (productId, horizonDays) => {
  const response = await api.post('/ml/forecast-jobs', {
    product_id: productId,
    horizon_days: horizonDays,
    full_retrain: false,
    reason: 'Inventory simulator needs current forecast coverage'
  })
  return response.data.job
}

export const getForecastJobStatus = async (jobId) => {
  const response = await api.get(`/ml/forecast-jobs/${jobId}`)
  return response.data.job
}
