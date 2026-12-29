import { Component, inject, OnInit } from '@angular/core';
import {
  FormControl,
  FormGroup,
  FormsModule,
  ReactiveFormsModule,
  Validators,
} from '@angular/forms';
import { ButtonModule } from 'primeng/button';
import { CheckboxModule } from 'primeng/checkbox';
import { InputTextModule } from 'primeng/inputtext';
import { PasswordModule } from 'primeng/password';
import { RippleModule } from 'primeng/ripple';
import { Router } from '@angular/router';
import { FloatLabel } from 'primeng/floatlabel';
import { MessageService } from 'primeng/api';
import { AuthService } from '../../services/auth.service';
import { CustomerCartService } from '../../services/customercart/customerCart.service';

@Component({
  selector: 'app-login',
  imports: [
    ButtonModule,
    CheckboxModule,
    InputTextModule,
    PasswordModule,
    FormsModule,
    RippleModule,
    ReactiveFormsModule,
    FloatLabel,
  ],
  templateUrl: './login.component.html',
  styleUrl: './login.component.css',
})
export class LoginComponent implements OnInit {
  private authService = inject(AuthService);
  private messageService = inject(MessageService);
  private router = inject(Router);
  private customerCart = inject(CustomerCartService);

  constructor() {}
  // login a user to the system
  loginFrom = new FormGroup({
    username: new FormControl('', Validators.required),
    password: new FormControl('', Validators.required),
  });

  ngOnInit(): void {
    if (this.authService.isLoggedIn()) {
      this.router.navigate(['/overview']);
    }
  }

  onSubmit() {
    const loginUserInput = this.loginFrom.value;
    this.authService.login(loginUserInput).subscribe({
      next: (res: any) => {
        this.authService.setToken(res.token);
        if (this.authService.getUserRole() === 'customer') {
          this.customerCart.loadMyCart().subscribe({
            next: (items) => {
              localStorage.setItem('savedItems', JSON.stringify(items));
              this.router.navigate(['/products/product-search']);
            },
            error: () => this.router.navigate(['/products/product-search']),
          });
        } else {
          this.router.navigate(['/overview']);
        }
        //Login message
        this.messageService.add({
          severity: 'success',
          summary: 'Success',
          detail: 'Login Successfully',
        });
      },
      error: (error: any) => {
        console.log(error);
        this.messageService.add({
          severity: 'error',
          summary: 'Error',
          detail: error.error.message,
        });
      },
    });
  }
}
