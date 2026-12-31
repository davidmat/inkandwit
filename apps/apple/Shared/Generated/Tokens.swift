// Generated from docs/design/riso-tokens.json. Do not edit: run `pnpm --filter @library/apple generate`.

import SwiftUI

nonisolated enum Ink {
    static let paper = InkColor(light: (0xFAFAFA, 1), dark: (0x121212, 1))
    static let paperRaised = InkColor(light: (0xFFFFFF, 1), dark: (0x1C1C1C, 1))
    static let tint = InkColor(light: (0xEFEFEF, 1), dark: (0x262626, 1))
    static let ink = InkColor(light: (0x141414, 1), dark: (0xF2F2F2, 1))
    static let inkReading = InkColor(light: (0x1F1F1F, 1), dark: (0xE4E4E4, 1))
    static let inkMuted = InkColor(light: (0x6B6B6B, 1), dark: (0xA6A6A6, 1),
        strong: (light: (0x1F1F1F, 1), dark: (0xE4E4E4, 1)))
    static let inkLine = InkColor(light: (0x141414, 1), dark: (0xF2F2F2, 1))
    static let lineControl = InkColor(light: (0x858585, 1), dark: (0x808080, 1))
    static let hairline = InkColor(light: (0xE2E2E2, 1), dark: (0x2E2E2E, 1),
        strong: (light: (0x141414, 1), dark: (0xF2F2F2, 1)))
    static let skeleton = InkColor(light: (0xECECEC, 1), dark: (0x262626, 1))
    static let pink = InkColor(light: (0xFF7FB6, 1), dark: (0xFF7FB6, 1))
    static let onPink = InkColor(light: (0x141414, 1), dark: (0x141414, 1))
    static let mark = InkColor(light: (0xFFC4DE, 1), dark: (0x7A2450, 1))
    static let markInk = InkColor(light: (0x141414, 1), dark: (0xFFFFFF, 1))
    static let plate = InkColor(light: (0x2F5AE0, 1), dark: (0x2348C4, 1))
    static let onPlate = InkColor(light: (0xFFFFFF, 1), dark: (0xFFFFFF, 1))
    static let onPlateMuted = InkColor(light: (0xE3E9FF, 1), dark: (0xE3E9FF, 1))
    static let link = InkColor(light: (0x2449C9, 1), dark: (0xA9B8FF, 1))
    static let action = InkColor(light: (0x2F5AE0, 1), dark: (0x8FA2FF, 1))
    static let onAction = InkColor(light: (0xFFFFFF, 1), dark: (0x141414, 1))
    static let actionHover = InkColor(light: (0x1F3FB0, 1), dark: (0xB4C0FF, 1))
    static let focus = InkColor(light: (0xD6337A, 1), dark: (0xFF9CC8, 1))
    static let danger = InkColor(light: (0xC4271F, 1), dark: (0xFF8A7A, 1))
    static let success = InkColor(light: (0x1D7A55, 1), dark: (0x6FDCAB, 1))
}
