import { ProductTransfer } from "./ProductTransfer";

/** Header island for /admin/products: a completed import reloads the page so the catalogue shows the new Draft products. */
export function ProductTransferActions() {
  return <ProductTransfer onImported={() => window.setTimeout(() => window.location.reload(), 1200)} />;
}
