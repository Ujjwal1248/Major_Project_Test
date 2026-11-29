# Orvix web client

The `client/` directory contains the React/Vite web application. It provides
role-based dashboards, inventory and product management, POS, reports,
forecasting views, competitive pricing, and account workflows.

## Development

```bash
cd client
npm install
npm run dev
```

The Vite server normally runs at `http://localhost:5174`. Configure the API
with `client/.env.local`:

```env
VITE_API_URL=http://localhost:5001/api
```

Production commands:

```bash
npm run build
npm run preview
npm run lint
```

## Frontend structure

```text
src/
  api/          Axios and feature API clients
  components/   Shared layout, charts, cards, scanner, tables, and controls
  pages/        Route-level dashboard and workflow screens
  config.js     Application name and API configuration
  index.css     Global tokens and component utility classes
  App.jsx       Router and protected routes
  main.jsx      React entry point
```

`ModernDashboardLayout` provides the authenticated shell: responsive sidebar,
breadcrumbs, search, theme toggle, profile menu, quick actions, animations,
and the API-backed notification panel. The notification panel refreshes when
opened, polls while open, marks an item read when clicked, and supports
marking all visible notifications as read.

## Routes

- `/admin` and `/staff` — role-specific dashboards
- `/products` — product management and product-specific actions
- `/inventory` — stock management
- `/billing` — POS and invoice creation
- `/sales` — sales history
- `/analytics` — forecasts and analytics
- `/competitive-pricing` — Apify competitor price comparison
- `/reports` — sales reports and exports
- `/company-profile` — invoice/shop details
- `/profile` — account preferences
- `/client` — customer shopping dashboard

## Design and accessibility

The Orvix design system is defined in `src/index.css` and
`tailwind.config.js`. It uses ocean teal and cyan accents, light/dark
surfaces, rounded cards, responsive spacing, Framer Motion transitions, and
reduced-motion support through `prefers-reduced-motion`. Interactive controls
include visible focus states and loading, empty, and error states.

## Competitive pricing UI

The page sends the selected product ID and checked platforms to the backend.
It clears previous results before a new search, shows progress and errors,
limits the display to the backend's verified results, highlights the lowest
price, and requires confirmation before applying a price. The UI never
creates competitor prices locally.
