import { redirect } from "next/navigation";
import { canDo } from "@/domain/rules";
import { OrderForm } from "@/components/OrderForm";
import { PageTitle, Panel } from "@/components/ui";
import { db } from "@/server/db";
import { productsWithStock } from "@/server/queries";
import { requireUser } from "@/server/session";
import { createOrderAction } from "../../../actions";

export default async function NewOrderPage() {
  const u = await requireUser();
  if (!canDo(u.role, "create")) redirect("/orders");
  const [customers, products] = await Promise.all([db.customer.findMany({ orderBy: { code: "asc" } }), productsWithStock()]);
  return (
    <>
      <PageTitle sub="登録しただけでは在庫を引き当てません。登録後に「確定」すると、その時点の在庫で引き当てます。">新規受注</PageTitle>
      <Panel className="max-w-4xl">
        <OrderForm action={createOrderAction} customers={customers} products={products} submitLabel="登録する" />
      </Panel>
    </>
  );
}
