"""CS2 item definition indexes: name, kind and buy price (used for equipment value)."""

from __future__ import annotations

# id: (display name, kind, price)
ITEMS: dict[int, tuple[str, str, int]] = {
    1: ("Desert Eagle", "pistol", 700), 2: ("Dual Berettas", "pistol", 300), 3: ("Five-SeveN", "pistol", 500),
    4: ("Glock-18", "pistol", 200), 7: ("AK-47", "rifle", 2700), 8: ("AUG", "rifle", 3300), 9: ("AWP", "sniper", 4750),
    10: ("FAMAS", "rifle", 2050), 11: ("G3SG1", "sniper", 5000), 13: ("Galil AR", "rifle", 1800),
    14: ("M249", "heavy", 5200), 16: ("M4A4", "rifle", 2900), 17: ("MAC-10", "smg", 1050), 19: ("P90", "smg", 2350),
    23: ("MP5-SD", "smg", 1500), 24: ("UMP-45", "smg", 1200), 25: ("XM1014", "heavy", 2000), 26: ("PP-Bizon", "smg", 1400),
    27: ("MAG-7", "heavy", 1300), 28: ("Negev", "heavy", 1700), 29: ("Sawed-Off", "heavy", 1100), 30: ("Tec-9", "pistol", 500),
    31: ("Zeus x27", "taser", 200), 32: ("P2000", "pistol", 200), 33: ("MP7", "smg", 1500), 34: ("MP9", "smg", 1250),
    35: ("Nova", "heavy", 1050), 36: ("P250", "pistol", 300), 38: ("SCAR-20", "sniper", 5000), 39: ("SG 553", "rifle", 3000),
    40: ("SSG 08", "sniper", 1700), 42: ("Knife", "knife", 0), 43: ("Flashbang", "flash", 200), 44: ("HE Grenade", "he", 300),
    45: ("Smoke Grenade", "smoke", 300), 46: ("Molotov", "molotov", 400), 47: ("Decoy", "decoy", 50),
    48: ("Incendiary", "molotov", 500), 49: ("C4", "bomb", 0), 59: ("Knife", "knife", 0), 60: ("M4A1-S", "rifle", 2900),
    61: ("USP-S", "pistol", 200), 63: ("CZ75-Auto", "pistol", 500), 64: ("R8 Revolver", "pistol", 600),
}
GRENADES = ("flash", "he", "smoke", "molotov", "decoy")
PRIMARY = ("rifle", "sniper", "smg", "heavy")


def item(i: int) -> tuple[str, str, int]:
    if i in ITEMS:
        return ITEMS[i]
    if 500 <= i < 600:
        return ("Knife", "knife", 0)
    return (f"Item {i}", "other", 0)


def kind(i: int) -> str:
    return item(i)[1]


def price(i: int) -> int:
    return item(i)[2]
