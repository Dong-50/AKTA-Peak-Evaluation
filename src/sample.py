"""Build the bundled synthetic example in memory."""

from math import exp, sin, tanh

NAME = 'Synthetic Peaks.csv'


def _peak(x, center, width, height):
    u = (x - center) / width
    u /= 1 + .14 * tanh(u)
    return height * exp(-.5 * u * u)


def sample() -> bytes:
    rows = [
        'Synthetic\t\tSynthetic\t\tSynthetic\t',
        'UV 1_280\t\tConductivity\t\tFraction\t',
        'mL\tmAU\tmL\tmS/cm\tmL\tFraction',
    ]
    for j in range(2401):
        x = j / 100
        uv = _peak(x, 10.65, .71, 132) + _peak(x, 15.82, .83, 70)
        cond = 12 + 2.8*tanh((x - 13) / 3.2) + .05*sin(.8*x)
        fraction = f'{7 + .8*j:.2f}\t{j + 1}' if j < 18 else '\t'
        rows.append(f'{x:.2f}\t{uv:.6f}\t{x:.2f}\t{cond:.6f}\t{fraction}')
    return '\r\n'.join(rows).encode('utf-16')
