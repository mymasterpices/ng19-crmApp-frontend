import { Component, computed, inject, OnInit, signal } from '@angular/core';
import { DecimalPipe, TitleCasePipe, Location } from '@angular/common';
import { SaveitemsService } from '../../../services/saveitems.service';
import { TableModule } from 'primeng/table';
import { environment } from '../../../../environments/environment';
import { ImageModule } from 'primeng/image';
import { CardModule } from 'primeng/card';
import { ButtonModule } from 'primeng/button';
import { TagModule } from 'primeng/tag';
import { Router, RouterLink } from '@angular/router';

@Component({
  selector: 'app-compare',
  imports: [
    TitleCasePipe,
    ImageModule,
    CardModule,
    TableModule,
    ButtonModule,
    TagModule,
    RouterLink,
    DecimalPipe,
  ],
  templateUrl: './compare.component.html',
  styleUrl: './compare.component.css',
})
export class CompareComponent implements OnInit {
  private _saveditemservice = inject(SaveitemsService);

  // with the other dependencies
  private location = inject(Location);
  private router = inject(Router);

  goBack(fallback = '/products/product-search'): void {
    // history.length > 1 means there is a previous page in this tab
    if (window.history.length > 1) {
      this.location.back();
    } else {
      this.router.navigateByUrl(fallback);
    }
  }

  // Make SavedItems reactive for Angular 20 control flow
  SavedItems = signal<any[]>([]);
  placeholder = 'public/imagenotfound.png';

  /** Payable price of a piece: saved final price, else calculated */
  priceOf(item: any): number {
    return item.final_price ?? this.getGrandTotal(item);
  }

  /** Lowest payable price (only when 2+ pieces are compared) */
  lowestPrice = computed<number | null>(() => {
    const list = this.SavedItems();
    return list.length > 1
      ? Math.min(...list.map((i) => this.priceOf(i)))
      : null;
  });

  ngOnInit(): void {
    this.getSavedProductsList();
  }

  // Get saved product list
  getSavedProductsList() {
    const productList = this._saveditemservice.getSavedList();
    this.SavedItems.set(productList || []);

    if (this.SavedItems().length > 0) {
      this.SavedItems().forEach((item) => this.resolveProductImage(item));
    }
  }

  getTotalDiamondAmount(diamonds: any[]) {
    if (!diamonds) return 0;
    return diamonds.reduce(
      (total, d) => total + (d.diamond_amount ?? d.dia_amt ?? d.amount ?? 0),
      0,
    );
  }

  getTotalStoneAmount(stones: any[]) {
    if (!stones) return 0;
    return stones.reduce(
      (total, s) =>
        total +
        (s.stone_amount ?? s.stone_amt ?? s.stone_sale_amount ?? s.amount ?? 0),
      0,
    );
  }

  getMakingChargeAmount(item: any): number {
    // 1. Calculate the base material cost once
    const materialSubtotal =
      (item.metal_amt || 0) +
      this.getTotalDiamondAmount(item.diamonds || []) +
      this.getTotalStoneAmount(item.stones || []);

    // 2. Check if it's a Percentage based charge
    if (item.making_charge && item.making_charge !== 0) {
      // Formula: (Material Cost * Percentage) / 100
      return (materialSubtotal * item.making_charge) / 100;
    }

    // 3. Check if it's a Flat Amount based charge
    else if (item.making_amt && item.making_amt !== 0) {
      // Usually, making_amt is a fixed value (e.g., $50),
      // so we return it directly.
      return item.making_amt;
    }

    // 4. Default to 0 if no charges exist
    return 0;
  }

  calculateGST(item: any): number {
    // 1. Get the base material sum
    const materialSubtotal =
      (item.metal_amt || 0) +
      this.getTotalDiamondAmount(item.diamonds || []) +
      this.getTotalStoneAmount(item.stones || []);

    // 2. Calculate Making Charges (as per your formula: (subtotal * charge) / 100)
    const makingChargeAmount =
      (materialSubtotal * (item.making_charge || 0)) / 100;

    // 3. Calculate 3% GST on the sum of both
    const totalBeforeTax = materialSubtotal + makingChargeAmount;

    return totalBeforeTax * 0.03;
  }

  getGrandTotal(item: any): number {
    const materials =
      (item.metal_amt || 0) +
      this.getTotalDiamondAmount(item.diamonds) +
      this.getTotalStoneAmount(item.stones);

    const making = this.getMakingChargeAmount(item);

    const subtotal = materials + making;
    const gst = subtotal * 0.03;

    return subtotal + gst;
  }

  private resolveProductImage(item: any) {
    const url = `${environment.SYNC_IMAGE_URL}/${encodeURIComponent(item.jewel_code)}.jpg`;

    const img = new Image();
    img.onload = () => {
      item.product_image_url = img.src;
      // trigger change detection for the signal since we mutated an object inside it
      this.SavedItems.set([...this.SavedItems()]);
    };
    img.onerror = () => {
      item.product_image_url = '';
    };
    img.src = url;
  }

  removeItemfromfavList(id: string) {
    this._saveditemservice.removeItem(id);
    this.getSavedProductsList();
  }
}
