// What a failed call means, in the person's language. Anything that is not an
// answer from the server is a phone without signal.
import DielysCore
import DielysDesign

extension Words {
    func problem(_ error: any Error) -> String {
        guard let refusal = error as? APIError else { return errorOffline }
        return switch refusal.code {
        case "rate-limited": commonErrorRateLimited
        case "invalid-token": signinErrorCodeInvalid
        case "token-expired": signinErrorCodeExpired
        case "invalid-credentials": signinErrorPassword
        default: commonErrorGeneric
        }
    }

    /// What is wrong with a password somebody is choosing, before it is sent:
    /// the server would only refuse it after an email had gone out (ADR 0019).
    /// Counted in UTF-16 units, as the server counts.
    func passwordProblem(_ password: String) -> String? {
        let length = password.utf16.count
        if length < AuthLimits.minPasswordLength {
            return passwordTooShort(n: AuthLimits.minPasswordLength)
        }
        return length > AuthLimits.maxPasswordLength ? passwordTooLong : nil
    }
}
