import { Component, computed, inject, signal } from '@angular/core';
import { Location } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';

import { ButtonModule } from 'primeng/button';
import { CardModule } from 'primeng/card';
import { InputTextModule } from 'primeng/inputtext';
import { SelectButtonModule } from 'primeng/selectbutton';
import { ConfirmDialogModule } from 'primeng/confirmdialog';
import { ConfirmationService, MessageService } from 'primeng/api';

import { environment } from '../../../../environments/environment';

// ─────────────────────────────────────────────
// Constants & helpers
// ─────────────────────────────────────────────
const CART_KEY = 'savedItems'; // same key the product-details page saves to
const INVOICE_DRAFT_KEY = 'invoiceDraft';
const GST_RATE = 0.03;

type DiscountType = 'amount' | 'percent';

const num = (v: any): number => +v || 0;
const round2 = (v: number): number =>
  Math.round((num(v) + Number.EPSILON) * 100) / 100;
const normCode = (v: any): string =>
  String(v ?? '')
    .trim()
    .toUpperCase();
const titleCase = (s: string) =>
  (s || '').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
const sumOf = <T>(list: T[], pick: (r: T) => number): number =>
  list.reduce((t, r) => t + num(pick(r)), 0);

// ─────────────────────────────────────────────
// View model of one cart piece
// ─────────────────────────────────────────────
interface Line {
  label: string;
  weight: number;
  pcs: number;
  amount: number;
}

/** Diamond or colour-stone block */
interface Group {
  title: string;
  rows: Line[];
  weight: number;
  pcs: number;
  avgRate: number;
  amount: number; // before discount
  discount: number;
  net: number; // after discount
}

interface CartCard {
  item: any;
  code: string;
  title: string;
  summary: string;
  listPrice: number; // before discount, inc. GST
  discount: number; // as saved (before GST)
  amount: number; // payable, inc. GST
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
  groups: Group[];
}

function makeGroup(
  title: string,
  rows: Line[],
  discount: number,
): Group | null {
  if (!rows.length) return null;
  const weight = sumOf(rows, (r) => r.weight);
  const amount = sumOf(rows, (r) => r.amount);
  return {
    title,
    rows,
    weight,
    pcs: sumOf(rows, (r) => r.pcs),
    avgRate: weight > 0 ? amount / weight : 0,
    amount,
    discount,
    net: amount - discount,
  };
}

function buildCard(item: any): CartCard {
  // ── Diamonds & stones ──
  const diaRows: Line[] = (item.diamonds || []).map((d: any) => ({
    label: [d.shape, [d.colour, d.clarity].filter(Boolean).join(' ')]
      .filter(Boolean)
      .join(' · '),
    weight: num(d.diamond_weight ?? d.dia_wt),
    pcs: num(d.diamond_pieces ?? d.diamond_pcs),
    amount: num(d.diamond_amount ?? d.dia_amt),
  }));
  const stoneRows: Line[] = (item.stones || []).map((s: any) => ({
    label: s.stone_type ?? s.type ?? '',
    weight: num(s.stone_weight ?? s.stone_wt),
    pcs: num(s.stone_pieces ?? s.stone_pcs),
    amount: num(s.stone_amount ?? s.stone_amt ?? s.stone_sale_amount),
  }));

  const metalAmt = num(item.metal_amt ?? item.metal_amount);
  const materials =
    metalAmt +
    sumOf(diaRows, (r) => r.amount) +
    sumOf(stoneRows, (r) => r.amount);

  // ── Making ──
  const makingCharge = num(item.making_charge);
  const makingFixed = num(item.making_amt ?? item.making_amount);
  const kind = makingCharge ? 'percent' : makingFixed ? 'fixed' : 'none';
  const makingAmt = makingCharge
    ? (materials * makingCharge) / 100
    : makingFixed;

  // ── Discounts saved with the item (before GST) ──
  const diaDisc = num(item.diamond_discount_amount);
  const stoneDisc = num(item.stone_discount_amount);
  const makingDisc = num(item.making_discount_amount);

  // ── Prices ──
  const listPrice = (materials + makingAmt) * (1 + GST_RATE);
  const amount = num(item.final_price) || num(item.grand_total) || listPrice;
  const savedDisc =
    num(item.discount_amount) || diaDisc + stoneDisc + makingDisc;
  // old items without saved discounts: remove the GST part of the price gap
  const discount = savedDisc
    ? round2(savedDisc)
    : Math.max(0, round2((listPrice - amount) / (1 + GST_RATE)));

  // ── Texts ──
  const karat = item.material
    ? `${item.material}K`
    : item.quality_code
      ? `${item.quality_code}K`
      : '';
  const netWt = num(item.net_weight ?? item.net_wt);
  const diaWt = sumOf(diaRows, (r) => r.weight);
  const stoneWt = sumOf(stoneRows, (r) => r.weight);
  const summary = [
    `${[karat, item.metal].filter(Boolean).join(' ')}${netWt ? ` ${netWt} g` : ''}`.trim(),
    diaWt ? `diamonds ${diaWt.toFixed(2)} ct` : '',
    stoneWt ? `stones ${stoneWt.toFixed(2)} ct` : '',
  ]
    .filter(Boolean)
    .join(' · ');

  return {
    item,
    code: item.jewel_code,
    title:
      `${titleCase(item.product_category)} ${titleCase(item.sub_category || item.subcategory)}`.trim(),
    summary,
    listPrice: round2(listPrice),
    discount,
    amount: round2(amount),
    metal: {
      karat,
      colour: item.metal_colour || item.metal || '',
      purity: item.purity ? num(item.purity) : null,
      netWt,
      grossWt: num(item.gross_weight ?? item.gross_wt),
      rate: num(item.metal_rate),
      amount: metalAmt,
    },
    making: {
      kind,
      percent: makingCharge,
      amount: makingAmt,
      discount: makingDisc,
    },
    groups: [
      makeGroup('Diamond', diaRows, diaDisc),
      makeGroup('Colour stone', stoneRows, stoneDisc),
    ].filter((g): g is Group => !!g),
  };
}

// ─────────────────────────────────────────────
// Component
// ─────────────────────────────────────────────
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
  providers: [ConfirmationService],
  templateUrl: './cart.component.html',
  styleUrl: './cart.component.css',
})
export class CartComponent {
  private router = inject(Router);
  private location = inject(Location);
  private confirm = inject(ConfirmationService);
  private messageService = inject(MessageService);

  // ── State ──
  items = signal<any[]>(this.readCart());
  cards = computed(() => this.items().map(buildCard));
  imageFailed = signal<Set<string>>(new Set());
  openSpecs = signal<Set<string>>(new Set());

  readonly discountOptions = [
    { label: '₹ Amount', value: 'amount' },
    { label: '% Percent', value: 'percent' },
  ];
  discountType = signal<DiscountType>('amount');
  discountInput = signal<number | null>(null);

  // ── Totals ──
  subtotal = computed(() => round2(sumOf(this.cards(), (c) => c.amount)));
  piecesDiscount = computed(() =>
    round2(sumOf(this.cards(), (c) => c.discount)),
  );

  discountError = computed(() => {
    const v = num(this.discountInput());
    if (v < 0) return 'Discount cannot be negative';
    if (this.discountType() === 'percent' && v > 100)
      return 'Percent cannot be more than 100';
    if (this.discountType() === 'amount' && v > this.subtotal())
      return `Discount cannot be more than the cart value (₹${this.inr(this.subtotal())})`;
    return '';
  });

  discountAmount = computed(() => {
    const v = num(this.discountInput());
    if (this.discountError() || v <= 0) return 0;
    return round2(
      this.discountType() === 'percent' ? (this.subtotal() * v) / 100 : v,
    );
  });

  total = computed(() =>
    round2(Math.max(0, this.subtotal() - this.discountAmount())),
  );

  // ── Local storage (read from and written back to the same key) ──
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
      /* storage blocked – cart still works for this session */
    }
  }

  // ── Actions ──
  goBack(fallback = '/products/product-search'): void {
    window.history.length > 1
      ? this.location.back()
      : this.router.navigateByUrl(fallback);
  }

  removeItem(code: string): void {
    this.writeCart(
      this.items().filter((i) => normCode(i?.jewel_code) !== normCode(code)),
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

  onDiscountTypeChange(type: DiscountType): void {
    this.discountType.set(type); // ₹ and % are not comparable, so start fresh
    this.discountInput.set(null);
  }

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
        purity: c.metal.karat || null,
        hsn_no: c.item.hsn_no ?? null,
        list_price: c.listPrice, // before piece discount, inc. GST
        piece_discount: c.discount, // before GST, as saved
        price: c.amount, // payable, inc. GST, before cart discount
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
    // this.router.navigateByUrl('/invoice');
  }

  // ── Template helpers ──
  inr(n: number): string {
    return (n || 0).toLocaleString('en-IN', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  }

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
  /** Closes the on-screen keyboard by removing focus from the input */
  closeKeyboard(event: Event): void {
    (event.target as HTMLElement | null)?.blur();
  }
}
