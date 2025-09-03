# -----IMPORTING NECESSARY MODULES---
import cv2
import mediapipe as mp
from mediapipe.tasks import python
from mediapipe.tasks.python import vision
import numpy as np
import math
import time
# -----MACOS SYSTEM CONTROL-----
from AppKit import NSWorkspace
from Quartz.CoreGraphics import *

# -----GESTURE STATE TRACKING-----
gesture_state = {
    "thumbs_up" : False,
    "swipe": False,
    #add more as needed
}

# -----HELPER METHODS-----
def vector(a, b):
    return np.array([b.x - a.x, b.y - a.y, b.z - a.z])

def angle_between(v1, v2):
    mag1 = math.sqrt(v1[0]**2 + v1[1]**2 + v1[2]**2)
    mag2 = math.sqrt(v2[0]**2 + v2[1]**2 + v2[2]**2)
    return math.acos(np.dot(v1, v2) / (mag1 * mag2))
    



# -----GESTURE CHECKS-----
def check_gigem(landmarks):
    global gesture_state

    fingers_folded = True
    for i in range(8, 21, 4):
        tip = landmarks.landmark[i]
        mcp = landmarks.landmark[i - 3]     #mcp is the base joint
        if tip.y < mcp.y:   #0,0 is top left so higher y = lower
            fingers_folded = False
            break      #this means the finger is likely extended
    
    #check if thumb tip above thumb base
    thumb_extended = landmarks.landmark[4].y < landmarks.landmark[2].y

    #check if thumb is aligned vertically
    thumb_vector = vector(landmarks.landmark[4], landmarks.landmark[2])
    thumb_upright_angle = angle_between(thumb_vector, np.array([0, 1, 0]))

    if thumb_extended and fingers_folded and thumb_upright_angle < math.radians(30):
        if not gesture_state["thumbs_up"]:
            gesture_state["thumbs_up"] = True   #mark as active
            print("GIG EM CUHHH")
            # TODO: put action here

# Global list to store previous palm positions
previous_positions = []

def palm_center(landmarks):
    points = [landmarks.landmark[i] for i in [0, 5, 9, 13, 17]]  # wrist + MCPs
    x = np.mean([p.x for p in points])
    y = np.mean([p.y for p in points])
    z = np.mean([p.z for p in points])
    return np.array([x, y, z])


def fingers_extended_toward_camera(landmarks, min_extended=4):
    extended_count = 0
    for i in range(8, 21, 4):  # index → pinky
        tip = landmarks.landmark[i]
        mcp = landmarks.landmark[i-3]
        if tip.z < mcp.z:
            extended_count += 1
    return extended_count >= min_extended


def wrist_flick_left(landmarks, frames_to_track=2, velocity_threshold=0.04, max_distance=0.5):
    """
    Detects a fast left flick of the wrist.
    Only triggers if:
      - Fingers mostly extended toward camera
      - Velocity exceeds threshold
      - Total displacement is below max_distance (to ignore large hand/arm swings)
    """
    global previous_positions

    # 1. Only track if fingers mostly extended
    if not fingers_extended_toward_camera(landmarks):
        previous_positions = []
        return False

    # 2. Track palm center
    center = palm_center(landmarks)
    previous_positions.append(center)

    # Keep only last N frames
    if len(previous_positions) > frames_to_track:
        previous_positions.pop(0)

    # 3. Need at least 2 positions to compute velocity
    if len(previous_positions) < 2:
        return False

    # 4. Compute motion along x-axis
    start = previous_positions[0]
    end = previous_positions[-1]
    motion_vector = end - start
    velocity_x = motion_vector[0] / (len(previous_positions) - 1)
    total_distance = np.linalg.norm(motion_vector)  # 3D distance

    # 5. Check for wrist flick: fast left motion + small total displacement
    if velocity_x < -velocity_threshold and total_distance <= max_distance:
        previous_positions = []  # reset after detection
        return True

    return False

# -----MACOS ACTION CALLS-----

def minimize_focused_window():
    system = AXUIElementCreateSystemWide()
    focused_app = system.copyAttributeValue_("AXFocusedApplication")
    if focused_app is None:
        return
    focused_window = focused_app.copyAttributeValue_(kAXFocusedWindowAttribute)
    if focused_window is None:
        return
    focused_window.performAction_(kAXMinimizeAction)

def switch_to_app(app_name: str):
    workspace = NSWorkspace.sharedWorkspace()
    apps = workspace.runningApplications()
    for app in apps:
        if app.localizedName() == app_name:
            app.activateWithOptions_(1)  # Bring app to front
            break

# -----MAIN LOOP-----

def main():

    #initialize mediapipe hands model
    mp_hands = mp.solutions.hands
    hands = mp_hands.Hands()
    mp_draw = mp.solutions.drawing_utils

    #use camera and split into frames
    cap = cv2.VideoCapture(0)   #0 is the default cam
    while True:
        #.read() returns 2 values: boolean for success and actual image
        ret, frame = cap.read()
        if not ret: break

        frame = cv2.flip(frame, 1)

        #mediapipe uses RGB, so need to convert BGR => RGB
        rgb_frame = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)

        result = hands.process(rgb_frame)

        #draw landmarks
        if result.multi_hand_landmarks:
            for landmarks in result.multi_hand_landmarks:
                mp_draw.draw_landmarks(frame, landmarks, mp_hands.HAND_CONNECTIONS)

                #checks for gestures
                check_gigem(landmarks)
                if(wrist_flick_left(landmarks)):
                    print("Swipe\n-----")
                    time.sleep(1)



        #display frame
        cv2.imshow("Camera", frame)

        #wait for key input to quit
        if (cv2.waitKey(1)) & 0xFF == ord('q'):     #bitwise operation to only get last bits, ensuring cross system compatibility
            break

    #lets go of camera
    cap.release()
    #deletes windows created by imshow()
    cv2.destroyAllWindows()

if __name__ == "__main__":
    main()