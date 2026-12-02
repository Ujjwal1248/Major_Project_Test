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
