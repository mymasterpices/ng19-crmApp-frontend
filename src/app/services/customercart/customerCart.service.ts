import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import {
  catchError,
  concatMap,
  defer,
  EMPTY,
  map,
  Observable,
  retry,
  Subject,
} from 'rxjs';

import { environment } from '../../../environments/environment';
import { AuthService } from './../auth.service';

export interface CustomerCartItem {
  jewel_code: string;
  product_category: string;
  sub_category: string;
  final_price: number; // payable, inc. GST
}

export interface CustomerCart {
  _id: string;
  customerName: string; // login name of the customer
  items: CustomerCartItem[];
  total: number;
  status: boolean; // false = new, true = read by the sales staff
  createdAt: string;
  updatedAt: string;
}

export interface CustomerCartList {
  success: boolean;
  count: number;
  unread: number;
  data: CustomerCart[];
}

@Injectable({ providedIn: 'root' })
export class CustomerCartService {
  private http = inject(HttpClient);
  private auth = inject(AuthService);
  private url = `${environment.API_URL}/api/customer-cart`;

  private changes = new Subject<{ userId: string; items: any[] }>();

  constructor() {
    // One request at a time, in order, so the last selection always wins
    this.changes
      .pipe(
        concatMap(({ userId, items }) =>
          defer(() =>
            // never save a cart into another login
            this.auth.getUserId() === userId
              ? this.http.post(this.url, { items })
              : EMPTY,
          ).pipe(
            retry({ count: 2, delay: 2000 }),
            catchError((err) => {
              console.error('Customer cart was not saved:', err);
              return EMPTY;
            }),
          ),
        ),
      )
      .subscribe();
  }

  // ─── Customer ─────────────────────────────────────────────

  /** Call after every change of "savedItems". Does nothing for staff logins. */
  sync(savedItems: any[]): void {
    if (this.auth.getUserRole() !== 'customer') return;
    this.changes.next({ userId: this.auth.getUserId(), items: savedItems });
  }

  /** "Mark Selection" button: saves the selection and alerts the admin on WhatsApp */
  send(savedItems: any[]): Observable<{ success: boolean; message: string }> {
    return this.http.post<{ success: boolean; message: string }>(
      `${this.url}/send`,
      { items: savedItems },
    );
  }

  /** The customer's unread selection, ready for "savedItems" (after login) */
  loadMyCart(): Observable<any[]> {
    return this.http
      .get<{ items: any[] }>(`${this.url}/mine`)
      .pipe(map((res) => res.items ?? []));
  }

  // ─── Sales staff / admin ──────────────────────────────────

  /** false = only new, true = only read, empty = all */
  getAll(status?: boolean): Observable<CustomerCartList> {
    return this.http.get<CustomerCartList>(this.url, {
      params: status === undefined ? {} : { status },
    });
  }

  getById(id: string): Observable<{ success: boolean; data: CustomerCart }> {
    return this.http.get<{ success: boolean; data: CustomerCart }>(
      `${this.url}/${id}`,
    );
  }

  /** true = read, false = new again */
  updateStatus(
    id: string,
    status: boolean,
  ): Observable<{ success: boolean; status: boolean }> {
    return this.http.patch<{ success: boolean; status: boolean }>(
      `${this.url}/${id}/status`,
      { status },
    );
  }

  /** Admin only */
  delete(id: string): Observable<{ success: boolean; message: string }> {
    return this.http.delete<{ success: boolean; message: string }>(
      `${this.url}/${id}`,
    );
  }
}
