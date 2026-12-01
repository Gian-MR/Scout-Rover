import { DEFAULT_VEHICLE, validateVehicle } from "../../../../simulation/vehicle.js";
import { $ } from "../../shared/dom.js";

const storageKey = "scout-rover.simulation.vehicle.v1";

export function bindVehicleSettings(applyVehicle) {
  const form = $("vehicleSettings");
  const status = $("vehicleSettingsStatus");
  let vehicle = DEFAULT_VEHICLE;
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved) vehicle = validateVehicle(JSON.parse(saved));
  } catch {
    // Fall back to the example profile when local storage is unavailable or invalid.
  }
  for (const [key, value] of Object.entries(vehicle)) form.elements.namedItem(key).value = value;
  if (vehicle !== DEFAULT_VEHICLE) status.textContent = "Saved setup loaded.";

  form.onsubmit = (event) => {
    event.preventDefault();
    status.dataset.error = "false";
    try {
      const values = Object.fromEntries([...new FormData(form)].map(([key, value]) => [key, Number(value)]));
      const next = validateVehicle(values);
      applyVehicle(next);
      status.textContent = "Vehicle setup applied.";
      try {
        localStorage.setItem(storageKey, JSON.stringify(next));
      } catch {
        status.textContent = "Vehicle setup applied for this session.";
      }
    } catch (error) {
      status.dataset.error = "true";
      status.textContent = error.message;
    }
  };

  return { vehicle };
}
