import { LayoutDashboard, ShoppingCart, History, Receipt, Printer, Package, PackagePlus, ArrowLeftRight, Search, ScanLine } from 'lucide-react';

/** Icon of each staff screen, the same on the phone's bottom bar and the laptop's side menu. */
export const STAFF_ICONS = {
  dashboard: LayoutDashboard, checkout: ShoppingCart, sales: History, expenses: Receipt,
  'print-barcode': Printer, 'screw-boxes': Package, receive: PackagePlus, transfer: ArrowLeftRight,
  lookup: Search, scanner: ScanLine,
};
