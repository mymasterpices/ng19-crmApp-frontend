import { Component, computed, inject, signal } from '@angular/core';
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
const CART_KEY = 'saveItems';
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

  // ── Cart items (from localStorage) ──
  items = signal<any[]>(this.readCart());
  imageFailed = signal<Set<string>>(new Set());

  // ── Discount on the whole cart ──
  readonly discountOptions = [
    { label: '₹ Amount', value: 'amount' },
    { label: '% Percent', value: 'percent' },
  ];
  discountType = signal<DiscountType>('amount');
  discountInput = signal<number | null>(null);

  // ── Totals ──
  /** Sum of every piece's price (inc. GST), before the cart discount */
  readonly subtotal = computed(() =>
    round2(this.items().reduce((s, i) => s + this.itemPrice(i), 0)),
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
      items: this.items().map((i) => ({
        jewel_code: i.jewel_code,
        product_category: i.product_category,
        sub_category: i.sub_category || i.subcategory || '',
        net_wt: i.net_wt ?? i.net_weight ?? null,
        gross_weight: i.gross_weight ?? null,
        purity: this.karat(i) || null,
        hsn_no: i.hsn_no ?? null,
        price: round2(this.itemPrice(i)), // inc. GST, before cart discount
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
  // Item helpers
  // ─────────────────────────────────────────
  private sumOf(list: any[] | undefined, key: string): number {
    return (list || []).reduce((t, r) => t + num(r?.[key]), 0);
  }

  /** Piece price: metal + diamonds + stones + making, plus 3% GST (RKJ Price) */
  itemPrice(item: any): number {
    const materials =
      num(item.metal_amt ?? item.metal_amount) +
      this.sumOf(item.diamonds, 'diamond_amount') +
      this.sumOf(item.stones, 'stone_sale_amount');

    let making = 0;
    if (num(item.making_charge)) {
      making = (materials * num(item.making_charge)) / 100;
    } else if (num(item.making_amt)) {
      making = num(item.making_amt);
    }

    const subtotal = materials + making;
    return subtotal + subtotal * GST_RATE;
  }

  karat(p: any): string {
    return p.material
      ? `${p.material}K`
      : (p.purity ?? (p.quality_code ? `${p.quality_code}K` : ''));
  }

  itemTitle(p: any): string {
    return `${tc(p.product_category || '')} ${tc(p.sub_category || p.subcategory || '')}`.trim();
  }

  specLine(p: any): string {
    const parts: string[] = [];
    const gold = [this.karat(p), p.metal].filter(Boolean).join(' ');
    const wt = p.net_wt ?? p.net_weight;
    if (gold || wt) parts.push(`${gold}${wt ? ` ${wt} g` : ''}`.trim());
    const dia = this.sumOf(p.diamonds, 'diamond_weight');
    if (dia) parts.push(`diamonds ${dia.toFixed(2)} ct`);
    return parts.join(' · ');
  }

  /** Indian-grouped number with 2 decimals, e.g. 73,306.93 */
  inr(n: number): string {
    return (n || 0).toLocaleString('en-IN', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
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
