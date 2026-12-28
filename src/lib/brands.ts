// Humenera.com was called HOAWS until 1 January 2027. Posts saved before the rename still carry
// brand 'HOAWS' in the database, so both names must keep routing to the same accounts. The
// environment variables also keep their HOAWS_* names: only the public name changed.
export const HUMENERA_BRAND = 'Humenera.com';

export function isHumeneraBrand(brand?: string | null): boolean {
  const name = (brand || '').trim().toLowerCase();
  return name === 'hoaws' || name === 'humenera' || name === 'humenera.com';
}

export function displayBrand(brand: string): string {
  return isHumeneraBrand(brand) ? HUMENERA_BRAND : brand;
}

export function isTesseraBrand(brand?: string | null): boolean {
  return (brand || '').trim().toLowerCase() === 'tessera lumen';
}
