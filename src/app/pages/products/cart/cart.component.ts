import { Component, computed, inject, signal } from '@angular/core';
import { Location } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';

// PrimeNG v19
import { ButtonModule } from 'primeng/button';
import { CardModule } from 'primeng/card';
import { InputTextModule } from 'primeng/inputtext';
import { SelectButtonModule } from 'primeng/selectbutton';
import { ConfirmDialogModule } from 'primeng/confirmdialog';
import { ConfirmationService, MessageService } from 'primeng/api';

import { environment } from '../../../../environments/environment';

// ─────────────────────────────────────────────
// Constants
// ─────────────────────────────────────────────
/** Same key the product-search page saves the cart under */
const CART_KEY = 'savedItems';
/** The invoice page reads the draft from here */
const INVOICE_DRAFT_KEY = 'invoiceDraft';
/** Route of your invoice page – change if yours is different */
const INVOICE_ROUTE = '/invoice';

const GST_RATE = 0.03;

type DiscountType = 'amount' | 'percent';

const num = (v: any): number => +v || 0;
const round2 = (v: number): number =>
  Math.round((num(v) + Number.EPSILON) * 100) / 100;
const tc = (s: string) =>
  (s || '').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
const normCode = (v: any): string =>
  String(v ?? '')
    .trim()
    .toUpperCase();

// ─────────────────────────────────────────────
// View model of one cart piece
// ─────────────────────────────────────────────
interface DiamondLine {
  weight: number;
  pcs: number;
  rate: number;
  shape: string;
  quality: string;
  amount: number;
}

interface StoneLine {
  weight: number;
  pcs: number;
  rate: number;
  type: string;
  amount: number;
}

interface CartCard {
  item: any;
  code: string;
  title: string;
  summary: string;

  /** price before any discount (inc. GST) */
  listPrice: number;
  /** listPrice - amount */
  discount: number;
  /** payable amount of the piece (inc. GST) */
  amount: number;

  metal: {
    karat: string;
    colour: string;
    purity: number | null;
    netWt: number;
    grossWt: number;
    rate: number;
    amount: number;
  };

  making: {
    kind: 'percent' | 'fixed' | 'none';
    percent: number;
    amount: number;
    discount: number;
  };

  diamond: {
    rows: DiamondLine[];
    weight: number;
    pcs: number;
    avgRate: number;
    amount: number;
    discount: number;
    net: number;
  } | null;

  stone: {
    rows: StoneLine[];
    weight: number;
    pcs: number;
    avgRate: number;
    amount: number;
    discount: number;
    net: number;
  } | null;
}

const sumOf = (list: any[] | undefined, pick: (r: any) => number): number =>
  (list || []).reduce((t, r) => t + num(pick(r)), 0);

const karatOf = (p: any): string =>
  p.material
    ? `${p.material}K`
    : (p.purity ?? (p.quality_code ? `${p.quality_code}K` : ''));

/** Builds everything the cart card shows from the saved product object */
function buildCard(item: any): CartCard {
  // ── Diamonds ──
  const diaRows: DiamondLine[] = (item.diamonds || []).map((d: any) => ({
    weight: num(d.diamond_weight ?? d.dia_wt),
    pcs: num(d.diamond_pieces ?? d.diamond_pcs),
    rate: num(d.diamond_rate ?? d.dia_rate),
    shape: [d.size || d.dia_size, d.shape].filter(Boolean).join(' / '),
    quality: [d.colour ?? d.diamond_colour, d.clarity ?? d.diamond_clarity]
      .filter(Boolean)
      .join(' '),
    amount: num(d.diamond_amount ?? d.dia_amt),
  }));

  // ── Stones ──
  const stoneRows: StoneLine[] = (item.stones || []).map((s: any) => ({
    weight: num(s.stone_weight ?? s.stone_wt),
    pcs: num(s.stone_pieces ?? s.stone_pcs),
    rate: num(s.stone_rate ?? s.stone_sale_rate),
    type: s.stone_type ?? s.type ?? '',
    amount: num(s.stone_amount ?? s.stone_amt ?? s.stone_sale_amount),
  }));

  const metalAmt = num(item.metal_amt ?? item.metal_amount);
  const diaAmt = sumOf(diaRows, (r) => r.amount);
  const stoneAmt = sumOf(stoneRows, (r) => r.amount);
  const materials = metalAmt + diaAmt + stoneAmt;

  // ── Making ──
  const makingCharge = num(item.making_charge);
  const makingFixed = num(item.making_amt ?? item.making_amount);
  let makingKind: 'percent' | 'fixed' | 'none' = 'none';
  let makingAmt = 0;
  if (makingCharge !== 0) {
    makingKind = 'percent';
    makingAmt = (materials * makingCharge) / 100;
  } else if (makingFixed !== 0) {
    makingKind = 'fixed';
    makingAmt = makingFixed;
  }

  // ── Prices ──
  const listSubtotal = materials + makingAmt;
  const listPrice = listSubtotal * (1 + GST_RATE);
  // saved final price wins; older items without it fall back to the calculated price
  const amount = num(item.final_price) || num(item.grand_total) || listPrice;
  const discount = Math.max(0, round2(listPrice - amount));

  // ── Discounts saved with the item ──
  const diaDisc = num(item.diamond_discount_amount);
  const stoneDisc = num(item.stone_discount_amount);
  const makingDisc = num(item.making_discount_amount);

  const diaWt = sumOf(diaRows, (r) => r.weight);
  const stoneWt = sumOf(stoneRows, (r) => r.weight);

  // ── Summary line ──
  const parts: string[] = [];
  const gold = [karatOf(item), item.metal].filter(Boolean).join(' ');
  const netWt = num(item.net_weight ?? item.net_wt);
  if (gold || netWt) parts.push(`${gold}${netWt ? ` ${netWt} g` : ''}`.trim());
  if (diaWt) parts.push(`diamonds ${diaWt.toFixed(2)} ct`);
  if (stoneWt) parts.push(`stones ${stoneWt.toFixed(2)} ct`);

  return {
    item,
    code: item.jewel_code,
    title:
      `${tc(item.product_category || '')} ${tc(item.sub_category || item.subcategory || '')}`.trim(),
    summary: parts.join(' · '),

    listPrice: round2(listPrice),
    discount,
    amount: round2(amount),

    metal: {
      karat: karatOf(item),
      colour: item.metal_colour || item.metal || '',
      purity: item.purity ? num(item.purity) : null,
      netWt,
      grossWt: num(item.gross_weight ?? item.gross_wt),
      rate: num(item.metal_rate),
      amount: metalAmt,
    },

    making: {
      kind: makingKind,
      percent: makingCharge,
      amount: makingAmt,
      discount: makingDisc,
    },

    diamond: diaRows.length
      ? {
          rows: diaRows,
          weight: diaWt,
          pcs: sumOf(diaRows, (r) => r.pcs),
          avgRate: diaWt > 0 ? diaAmt / diaWt : 0,
          amount: diaAmt,
          discount: diaDisc,
          net: diaAmt - diaDisc,
        }
      : null,

    stone: stoneRows.length
      ? {
          rows: stoneRows,
          weight: stoneWt,
          pcs: sumOf(stoneRows, (r) => r.pcs),
          avgRate: stoneWt > 0 ? stoneAmt / stoneWt : 0,
          amount: stoneAmt,
          discount: stoneDisc,
          net: stoneAmt - stoneDisc,
        }
      : null,
  };
}

@Component({
  selector: 'app-cart',
  imports: [
    FormsModule,
    RouterLink,
    ButtonModule,
    CardModule,
    InputTextModule,
    SelectButtonModule,
    ConfirmDialogModule,
  ],
  // ConfirmationService must be provided at the same level as <p-confirmdialog />
  providers: [ConfirmationService],
  templateUrl: './cart.component.html',
  styleUrl: './cart.component.css',
})
export class CartComponent {
  private router = inject(Router);
  private confirm = inject(ConfirmationService);
  private messageService = inject(MessageService);

  // with the other dependencies
  private location = inject(Location);

  goBack(fallback = '/products/product-search'): void {
    // history.length > 1 means there is a previous page in this tab
    if (window.history.length > 1) {
      this.location.back();
    } else {
      this.router.navigateByUrl(fallback);
    }
  }

  // ── Cart items (from localStorage) ──
  items = signal<any[]>(this.readCart());
  imageFailed = signal<Set<string>>(new Set());

  /** One view model per piece (price, discount, amount, specification) */
  readonly cards = computed(() => this.items().map((i) => buildCard(i)));

  // ── Specification panels (all collapsed by default) ──
  openSpecs = signal<Set<string>>(new Set());

  toggleSpec(code: string): void {
    this.openSpecs.update((s) => {
      const next = new Set(s);
      next.has(code) ? next.delete(code) : next.add(code);
      return next;
    });
  }

  isSpecOpen(code: string): boolean {
    return this.openSpecs().has(code);
  }

  // ── Discount on the whole cart ──
  readonly discountOptions = [
    { label: '₹ Amount', value: 'amount' },
    { label: '% Percent', value: 'percent' },
  ];
  discountType = signal<DiscountType>('amount');
  discountInput = signal<number | null>(null);

  // ── Totals ──
  /** Sum of every piece's payable amount (inc. GST, after per-piece discounts) */
  readonly subtotal = computed(() =>
    round2(this.cards().reduce((s, c) => s + c.amount, 0)),
  );

  /** Total of the per-piece discounts (inc. GST effect) */
  readonly piecesDiscount = computed(() =>
    round2(this.cards().reduce((s, c) => s + c.discount, 0)),
  );

  /** Message shown under the discount box when the value is not allowed */
  readonly discountError = computed(() => {
    const v = num(this.discountInput());
    if (v < 0) return 'Discount cannot be negative';
    if (this.discountType() === 'percent' && v > 100)
      return 'Percent cannot be more than 100';
    if (this.discountType() === 'amount' && v > this.subtotal())
      return `Discount cannot be more than the cart value (₹${this.inr(this.subtotal())})`;
    return '';
  });

  /** Discount in rupees (0 while the entered value is invalid) */
  readonly discountAmount = computed(() => {
    if (this.discountError()) return 0;
    const v = num(this.discountInput());
    if (v <= 0) return 0;
    return this.discountType() === 'percent'
      ? round2((this.subtotal() * v) / 100)
      : round2(v);
  });

  readonly total = computed(() =>
    round2(Math.max(0, this.subtotal() - this.discountAmount())),
  );

  // ─────────────────────────────────────────
  // Cart storage
  // ─────────────────────────────────────────
  private readCart(): any[] {
    try {
      const parsed = JSON.parse(localStorage.getItem(CART_KEY) ?? '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  private writeCart(list: any[]): void {
    this.items.set(list);
    try {
      localStorage.setItem(CART_KEY, JSON.stringify(list));
    } catch {
      /* storage blocked – the cart still works for this session */
    }
  }

  removeItem(code: string): void {
    const target = normCode(code);
    this.writeCart(
      this.items().filter((i) => normCode(i?.jewel_code) !== target),
    );
  }

  clearCart(): void {
    this.confirm.confirm({
      header: 'Clear cart',
      message: 'Remove all pieces from the cart?',
      icon: 'pi pi-exclamation-triangle',
      acceptLabel: 'Clear',
      rejectLabel: 'Cancel',
      accept: () => {
        this.writeCart([]);
        this.discountInput.set(null);
        this.openSpecs.set(new Set());
      },
    });
  }

  // ─────────────────────────────────────────
  // Discount
  // ─────────────────────────────────────────
  onDiscountTypeChange(type: DiscountType): void {
    // % and ₹ values are not comparable, so start fresh
    this.discountType.set(type);
    this.discountInput.set(null);
  }

  // ─────────────────────────────────────────
  // Send to invoice
  // ─────────────────────────────────────────
  sendToInvoice(): void {
    if (!this.items().length) return;

    if (this.discountError()) {
      this.messageService.add({
        severity: 'error',
        summary: 'Check discount',
        detail: this.discountError(),
      });
      return;
    }

    const draft = {
      createdAt: new Date().toISOString(),
      items: this.cards().map((c) => ({
        jewel_code: c.item.jewel_code,
        product_category: c.item.product_category,
        sub_category: c.item.sub_category || c.item.subcategory || '',
        net_wt: c.item.net_wt ?? c.item.net_weight ?? null,
        gross_weight: c.item.gross_weight ?? null,
        purity: karatOf(c.item) || null,
        hsn_no: c.item.hsn_no ?? null,
        list_price: c.listPrice, // before the piece discount, inc. GST
        piece_discount: c.discount,
        price: c.amount, // payable, inc. GST, before the cart discount
      })),
      subtotal: this.subtotal(),
      discount_type: this.discountType(),
      discount_value: num(this.discountInput()),
      discount_amount: this.discountAmount(),
      total: this.total(),
    };

    try {
      localStorage.setItem(INVOICE_DRAFT_KEY, JSON.stringify(draft));
    } catch {
      this.messageService.add({
        severity: 'error',
        summary: 'Failed',
        detail: 'Could not prepare the invoice',
      });
      return;
    }

    // this.router.navigateByUrl(INVOICE_ROUTE);
  }

  // ─────────────────────────────────────────
  // Helpers
  // ─────────────────────────────────────────

  /** Indian-grouped number with 2 decimals, e.g. 73,306.93 */
  inr(n: number): string {
    return (n || 0).toLocaleString('en-IN', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  }

  /** Weight with a fixed number of decimals */
  wt(n: number, digits = 3): string {
    return (n || 0).toFixed(digits);
  }

  imageUrl(code: string, url?: string): string {
    return (
      url || `${environment.SYNC_IMAGE_URL}/${encodeURIComponent(code)}.jpg`
    );
  }

  onImgError(code: string): void {
    this.imageFailed.update((s) => new Set(s).add(code));
  }
}
