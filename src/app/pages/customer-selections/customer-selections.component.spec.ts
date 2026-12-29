import { ComponentFixture, TestBed } from '@angular/core/testing';

import { CustomerSelectionsComponent } from './customer-selections.component';

describe('CustomerSelectionsComponent', () => {
  let component: CustomerSelectionsComponent;
  let fixture: ComponentFixture<CustomerSelectionsComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [CustomerSelectionsComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(CustomerSelectionsComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
