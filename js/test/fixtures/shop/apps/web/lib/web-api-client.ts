// Written the way NSwag generates a fetch client.
export class TicketsClient {
    private http: { fetch(url: RequestInfo, init?: RequestInit): Promise<Response> };
    private baseUrl: string;

    constructor(baseUrl?: string, http?: { fetch(url: RequestInfo, init?: RequestInit): Promise<Response> }) {
        this.http = http ? http : window as any;
        this.baseUrl = baseUrl ?? "";
    }

    closeTicket(id: number): Promise<void> {
        let url_ = this.baseUrl + "/api/Tickets/{id}/close";
        url_ = url_.replace("{id}", encodeURIComponent("" + id));
        url_ = url_.replace(/[?&]$/, "");
        let options_: RequestInit = { method: "POST", headers: { "Accept": "application/json" } };
        return this.http.fetch(url_, options_).then(() => undefined);
    }
}
