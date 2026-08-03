# Stack
- React + TypeScript, MobX for state, CSS Modules for styling
- NO Tailwind, NO styled-components, NO Redux
- Component library: <Mantine/AntD — whichever you picked>
- Backend: Express + <Prisma/Drizzle> + PostgreSQL

# Rules
- Stock changes ONLY via stock_movements insert inside a transaction
- Never mutate stock_balances directly
- Money and quantities: NUMERIC in DB, never JS float arithmetic
- API returns errors as { error: { code, message } }