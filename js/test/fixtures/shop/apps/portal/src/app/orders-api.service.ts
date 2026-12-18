import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { environment } from '../environments/environment';

@Injectable({ providedIn: 'root' })
export class OrdersApi {
  constructor(private http: HttpClient) {}

  list() {
    return this.http.get<unknown[]>(`${environment.apiUrl}/orders`);
  }

  remove(id: string) {
    return this.http.delete(environment.apiUrl + '/orders/' + id);
  }
}
