import { TitleCasePipe } from '@angular/common';
import {
  effect,
  inject,
  output,
  signal,
  Component,
  computed,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { catchError, exhaustMap, filter, of, timer } from 'rxjs';
import { MessageService } from 'primeng/api';
import { ButtonModule } from 'primeng/button';
import { DrawerModule } from 'primeng/drawer';

import {
  CustomerCart,
  CustomerCartService,
} from '../../services/customercart/customerCart.service';

const REFRESH_MS = 30_000; // check for new selections every 30 seconds

@Component({
  selector: 'app-notifications',
  imports: [ButtonModule, DrawerModule, TitleCasePipe],
  templateUrl: './notifications.component.html',
  styleUrl: './notifications.component.css',
})
export class NotificationsComponent {
  private cartService = inject(CustomerCartService);
  private messageService = inject(MessageService);

  open = signal(false);
  loaded = signal(false);
  failed = signal(false);
  /** Selections with status false */
  carts = signal<CustomerCart[]>([]);
  /** Card whose cross was clicked, while the status is being saved */
  saving = signal<string | null>(null);

  /** Current time, refreshed on every check so "1 hour ago" stays correct */
  private now = signal(Date.now());

  /** Number on the bell; undefined hides it */
  badge = computed(() => {
    const n = this.cartsCount().length;
    return n > 9 ? '9+' : n > 0 ? String(n) : undefined;
  });

  unreadCount = output<number>();
  cartsCount = signal<CustomerCart[]>([]);

  constructor() {
    effect(() => this.unreadCount.emit(this.carts().length));

    timer(0, REFRESH_MS)
      .pipe(
        // no calls while the tab is in the background or a status is being saved
        filter(() => !document.hidden && !this.saving()),
        exhaustMap(() =>
          this.cartService.getAll(false).pipe(catchError(() => of(null))),
        ),
        takeUntilDestroyed(),
      )
      .subscribe((res) => {
        this.now.set(Date.now());
        this.loaded.set(true);
        this.failed.set(!res);
        if (res) this.carts.set(res.data); // on an error keep the old cards
      });
  }

  openPanel(): void {
    this.now.set(Date.now());
    this.open.set(true);
  }

  /** Cross icon: status -> true (read), then the card disappears */
  markRead(cart: CustomerCart): void {
    this.saving.set(cart._id);
    this.cartService.updateStatus(cart._id, true).subscribe({
      next: () => {
        this.carts.update((list) => list.filter((c) => c._id !== cart._id));
        this.saving.set(null);
      },
      error: (err) => {
        this.saving.set(null);
        this.messageService.add({
          severity: 'error',
          summary: 'Error',
          detail:
            err?.error?.message || 'Could not mark as read. Please try again.',
        });
      },
    });
  }

  /** 3184829.31 -> "31,84,829" */
  inr(value: number): string {
    return (value || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 });
  }

  /** "Just now", "5 minutes ago", "1 hour ago", "2 days ago" */
  timeAgo(date: string): string {
    const minutes = Math.floor(
      (this.now() - new Date(date).getTime()) / 60_000,
    );
    if (minutes < 1) return 'Just now';
    if (minutes < 60) return this.ago(minutes, 'minute');
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return this.ago(hours, 'hour');
    return this.ago(Math.floor(hours / 24), 'day');
  }

  private ago(n: number, unit: string): string {
    return `${n} ${unit}${n === 1 ? '' : 's'} ago`;
  }
}
