// Popup uses ForegroundServerNotificationsService and never connects to SignalR directly.
export class SignalRConnectionService {
  connect() {
    throw new Error("SignalRConnectionService is not used in the browser popup.");
  }
}
