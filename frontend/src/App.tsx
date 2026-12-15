import { observer } from 'mobx-react-lite';
import { useEffect } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router';

import AddIncome from './pages/AddIncome/AddIncome.tsx';
import AppLayout from './pages/AppLayout/AppLayout.tsx';
import AuditLog from './pages/AuditLog/AuditLog.tsx';
import ClientDetail from './pages/ClientDetail/ClientDetail.tsx';
import Clients from './pages/Clients/Clients.tsx';
import Expenses from './pages/Expenses/Expenses.tsx';
import ItemDetail from './pages/ItemDetail/ItemDetail.tsx';
import AuthLoading from './pages/Login/AuthLoading.tsx';
import Login from './pages/Login/Login.tsx';
import Overview from './pages/Overview/Overview.tsx';
import NewSale from './pages/NewSale/NewSale.tsx';
import PaySupplier from './pages/PaySupplier/PaySupplier.tsx';
import RecordPayment from './pages/RecordPayment/RecordPayment.tsx';
import SaleDetail from './pages/SaleDetail/SaleDetail.tsx';
import Sales from './pages/Sales/Sales.tsx';
import Staff from './pages/Staff/Staff.tsx';
import Stats from './pages/Stats/Stats.tsx';
import SupplierDetail from './pages/SupplierDetail/SupplierDetail.tsx';
import Suppliers from './pages/Suppliers/Suppliers.tsx';
import Warehouse from './pages/Warehouse/Warehouse.tsx';
import StoreProvider from './stores/StoreProvider.tsx';
import { useStore } from './stores/useStore.ts';

/**
 * Real routes rather than the prototype's single `view` string, so the back
 * button, a bookmarked item and a reload all behave. Paths nest under their
 * section, which is also what drives the sidebar's active state.
 *
 * Signing out swaps the whole route table for the login screen rather than
 * redirecting to it, so no authenticated route is left mounted to render one
 * last time against a cleared session.
 */
const Routing = observer(function Routing() {
  const { auth } = useStore();

  // The session lives in an HttpOnly cookie, which JavaScript cannot read — so
  // the only way to know whether we are signed in is to ask the server once on
  // boot. This is also what makes a reload keep you logged in.
  useEffect(() => {
    void auth.restore();
  }, [auth]);

  if (auth.initialising) return <AuthLoading />;
  if (!auth.isAuthenticated) return <Login />;

  return (
    <Routes>
      <Route element={<AppLayout />}>
        <Route index element={<Navigate to="/overview" replace />} />
        <Route path="overview" element={<Overview />} />

        <Route path="warehouse" element={<Warehouse />} />
        <Route path="warehouse/items/:itemId" element={<ItemDetail />} />
        {/* Recording a delivery is entering what it cost, so the page does not
            exist for anyone who may not see that. Removed from the table rather
            than guarded inside the component: with no route to match, the
            catch-all below sends a typed or bookmarked URL back to Склад. */}
        {auth.canSeePurchasing && <Route path="warehouse/income" element={<AddIncome />} />}

        <Route path="sales" element={<Sales />} />
        {/* `sales/new` wins over `sales/:saleId`: React Router ranks the
            static segment above the dynamic one regardless of order. */}
        <Route path="sales/new" element={<NewSale />} />
        <Route path="sales/:saleId" element={<SaleDetail />} />

        <Route path="clients" element={<Clients />} />
        <Route path="clients/:clientId" element={<ClientDetail />} />
        <Route path="clients/:clientId/payment" element={<RecordPayment />} />

        <Route path="suppliers" element={<Suppliers />} />
        <Route path="suppliers/:supplierId" element={<SupplierDetail />} />
        <Route path="suppliers/:supplierId/payment" element={<PaySupplier />} />

        <Route path="staff" element={<Staff />} />
        <Route path="expenses" element={<Expenses />} />

        {/* Admins only (root permission), and absent rather than guarded, like
            warehouse/income: a typed or bookmarked URL falls through to Обзор.
            The API refuses both to anyone else as well. */}
        {auth.isRoot && <Route path="stats" element={<Stats />} />}
        {auth.isRoot && <Route path="logs" element={<AuditLog />} />}

        <Route path="*" element={<Navigate to="/overview" replace />} />
      </Route>
    </Routes>
  );
});

export default function App() {
  return (
    <StoreProvider>
      <BrowserRouter>
        <Routing />
      </BrowserRouter>
    </StoreProvider>
  );
}
