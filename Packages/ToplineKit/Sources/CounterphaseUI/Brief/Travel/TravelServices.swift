// Apple Maps and CoreLocation for travel times. Only used while travel times are on (Settings → Brief). What goes to
// Apple: the event's address (to find it) and the two points of each route (to time it). Nothing else.

import Foundation
import CoreLocation
import MapKit
import CounterphaseCore

/// `TravelEstimator` on MapKit: `MKGeocodingRequest` (macOS 26) or `CLGeocoder` to find the address,
/// `MKDirections.calculateETA` for the time.
public struct MapKitTravelEstimator: TravelEstimator {
    public init() {}

    public func locate(_ address: String, near: TravelPoint?) async throws -> TravelPoint? {
        if #available(macOS 26, *) {
            if let request = MKGeocodingRequest(addressString: address) {
                if let near {
                    request.region = MKCoordinateRegion(center: CLLocationCoordinate2D(latitude: near.latitude, longitude: near.longitude),
                                                        latitudinalMeters: 200_000, longitudinalMeters: 200_000)
                }
                if let location = try? await request.mapItems.first?.location {
                    return TravelPoint(latitude: location.coordinate.latitude, longitude: location.coordinate.longitude)
                }
            }
        } else {
            let region = near.map {
                CLCircularRegion(center: CLLocationCoordinate2D(latitude: $0.latitude, longitude: $0.longitude), radius: 100_000, identifier: "near")
            }
            if let c = (try? await CLGeocoder().geocodeAddressString(address, in: region))?.first?.location?.coordinate {
                return TravelPoint(latitude: c.latitude, longitude: c.longitude)
            }
        }
        // Fallback for venue / POI names (e.g. "Deptford Better Leisure Centre") that address geocoding misses.
        return await searchPOI(address, near: near)
    }

    private func searchPOI(_ query: String, near: TravelPoint?) async -> TravelPoint? {
        let req = MKLocalSearch.Request()
        req.naturalLanguageQuery = query
        if let near {
            req.region = MKCoordinateRegion(center: CLLocationCoordinate2D(latitude: near.latitude, longitude: near.longitude),
                                            latitudinalMeters: 100_000, longitudinalMeters: 100_000)
        }
        guard let item = (try? await MKLocalSearch(request: req).start())?.mapItems.first else { return nil }
        if #available(macOS 26, *) {
            let c = item.location.coordinate
            return TravelPoint(latitude: c.latitude, longitude: c.longitude)
        }
        let c = item.placemark.coordinate
        return TravelPoint(latitude: c.latitude, longitude: c.longitude)
    }

    public func travelTime(from: TravelPoint, to: TravelPoint, mode: TravelMode, arrivingBy: Date) async throws -> TimeInterval? {
        let request = MKDirections.Request()
        request.source = Self.item(from)
        request.destination = Self.item(to)
        request.transportType = switch mode {
        case .driving: .automobile
        case .transit: .transit
        case .walking: .walking
        case .cycling: .cycling
        }
        if arrivingBy > Date() { request.arrivalDate = arrivingBy }
        do {
            let t = try await MKDirections(request: request).calculateETA().expectedTravelTime
            return t > 0 ? t : nil
        } catch let e as MKError where e.code == .directionsNotFound {
            return nil     // no transit (or cycling) data here: the mode is left off the card
        }
    }

    private static func item(_ p: TravelPoint) -> MKMapItem {
        let location = CLLocation(latitude: p.latitude, longitude: p.longitude)
        if #available(macOS 26, *) { return MKMapItem(location: location, address: nil) }
        return MKMapItem(placemark: MKPlacemark(coordinate: location.coordinate))
    }
}

/// Where trips start when "Current location" is chosen.
public protocol TravelLocating: Sendable {
    func currentLocation() async -> TravelPoint?
    /// Asks macOS for when-in-use access when the user has not decided yet.
    @MainActor func requestAccess()
    @MainActor var accessDenied: Bool { get }
}

/// When-in-use location through `CLLocationUpdate`. A fix is reused for ten minutes; no fix within ten seconds is no fix.
public actor CoreLocationTravelLocator: TravelLocating {
    private var last: (date: Date, point: TravelPoint)?

    public init() {}

    public func currentLocation() async -> TravelPoint? {
        if let last, Date().timeIntervalSince(last.date) < 600 { return last.point }
        guard await Self.authorised else { return nil }
        let point = await withTaskGroup(of: TravelPoint?.self) { group in
            group.addTask { await Self.fix() }
            group.addTask { try? await Task.sleep(for: .seconds(10)); return nil }
            let first = await group.next() ?? nil
            group.cancelAll()
            return first
        }
        if let point { last = (Date(), point) }
        return point
    }

    @MainActor public func requestAccess() {
        if Self.manager == nil { Self.manager = CLLocationManager() }
        if Self.manager?.authorizationStatus == .notDetermined { Self.manager?.requestWhenInUseAuthorization() }
    }

    @MainActor public var accessDenied: Bool {
        [.denied, .restricted].contains(CLLocationManager().authorizationStatus)
    }

    /// Kept alive so the macOS prompt is not dismissed with its manager.
    @MainActor private static var manager: CLLocationManager?

    @MainActor static var authorised: Bool {
        let s = CLLocationManager().authorizationStatus
        return s == .authorizedAlways || s == .authorized
    }

    private static func fix() async -> TravelPoint? {
        do {
            for try await update in CLLocationUpdate.liveUpdates() {
                if Task.isCancelled { return nil }
                if update.authorizationDenied || update.authorizationDeniedGlobally || update.authorizationRestricted { return nil }
                if let l = update.location { return TravelPoint(latitude: l.coordinate.latitude, longitude: l.coordinate.longitude) }
            }
        } catch {}
        return nil
    }
}

/// No location (previews, tests).
public struct NoTravelLocator: TravelLocating {
    public init() {}
    public func currentLocation() async -> TravelPoint? { nil }
    @MainActor public func requestAccess() {}
    @MainActor public var accessDenied: Bool { false }
}
